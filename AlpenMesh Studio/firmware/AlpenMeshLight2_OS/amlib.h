// AlpenMesh Light 2 OS - geraeteunabhaengiger Teil (Einstellungen, Klangfilter, Akku-Prozent, USB-Protokoll).
// Wird auf dem RP2040 und zum Testen nativ auf dem PC kompiliert (gleicher Code).
//
// USB-Protokoll (Version 1), Textzeilen mit '\n':
//   PC -> Geraet : BEFEHL [Argumente]
//   Geraet -> PC : genau eine Antwortzeile  ={...JSON...}
//                  bei PUT zusaetzlich je Datenblock  +<Bytes bisher>
//                  alle anderen Zeilen sind Protokoll-/Debugausgaben und werden von der App nur angezeigt.
//   HELLO | STATUS | GET | SET <key> <wert> | CMD <play|pause|toggle|next|prev|on|off|beep|vol N|track N>
//   TRACKS | LS <pfad> | CARD | RESCAN | MKDIR <pfad> | RM <pfad> | MV <von>\t<nach>
//   PUT <groesse> <crc32hex> <pfad>   -> ={"ok":true,"chunk":N}, dann Rohdaten in Bloecken zu N Bytes,
//                                        nach jedem Block +<summe>, am Ende ={"ok":true} (oder Fehler)
//   GETF <pfad>                       -> ={"ok":true,"size":N}, N Rohbytes, ={"ok":true,"crc":"xxxxxxxx"}
//   BOOTSEL | REBOOT | FACTORY
#pragma once
#include <stdint.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

#define AM_FW_VERSION "2.0.2"
#define AM_PROTO 1
#define AM_DEVICE "AlpenMesh Light 2"

namespace am {

// ------------------------------------------------------------------------------------------------ Einstellungen
const int VOL_STEPS = 24;
const uint32_t SET_MAGIC = 0xA1E52001;

struct Settings {
  uint32_t magic;
  int8_t vol;          // aktuelle Lautstaerke 1..24
  int8_t volMax;       // Obergrenze 1..24
  int8_t volStart;     // 0 = wie zuletzt, sonst feste Start-Lautstaerke 1..24
  int8_t bass;         // -6..+9 dB (Kuhschwanz ca. 340 Hz)
  int8_t treble;       // -6..+6 dB (Kuhschwanz ab ca. 2 kHz)
  int8_t balance;      // -10..+10 dB, + = rechts lauter (links leiser)
  uint8_t mono;        // 0/1 beide Ohren gleiches Signal
  uint8_t shuffle;     // 0/1
  uint8_t resume;      // 0/1 im Lied an der letzten Stelle weiter
  uint8_t beeps;       // 0/1 Pieptoene (Einschalten, Akku, Grenzen)
  uint8_t ledPlay;     // 0 = LED beim Spielen aus, 1 = kurzes Blinken alle 3 s
  uint8_t rsv0;
  uint16_t autoOffMin; // Selbstabschaltung nach x min Pause, 0 = nie
  uint16_t rsv1;
  char name[24];       // Geraetename
  char folder[96];     // nur dieser Ordner wird gespielt, "" = alle
  // Zustand
  char lastPath[160];
  uint32_t lastPos;    // Byte-Position im Lied
  // Statistik
  uint32_t playSec;
  uint32_t powerOns;
  uint32_t uploads;
};

inline void defaults(Settings &s, bool keepStats = false) {
  Settings o = s;
  memset(&s, 0, sizeof(s));
  s.magic = SET_MAGIC; s.vol = 10; s.volMax = VOL_STEPS; s.volStart = 0;
  s.bass = 0; s.treble = 0; s.balance = 0; s.mono = 0;
  s.shuffle = 1; s.resume = 1; s.beeps = 1; s.ledPlay = 1; s.autoOffMin = 10;
  strcpy(s.name, "AlpenMesh");
  if (keepStats) { s.playSec = o.playSec; s.powerOns = o.powerOns; s.uploads = o.uploads; strcpy(s.name, o.name); }
}

inline int clampi(int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }

// gespeicherte Werte nach dem Laden pruefen (kaputter Flash, aeltere Version)
inline void sanitize(Settings &s) {
  s.volMax = clampi(s.volMax, 1, VOL_STEPS);
  s.vol = clampi(s.vol, 1, s.volMax);
  s.volStart = clampi(s.volStart, 0, VOL_STEPS);
  s.bass = clampi(s.bass, -6, 9); s.treble = clampi(s.treble, -6, 6); s.balance = clampi(s.balance, -10, 10);
  s.mono = !!s.mono; s.shuffle = !!s.shuffle; s.resume = !!s.resume; s.beeps = !!s.beeps; s.ledPlay = !!s.ledPlay;
  if (s.autoOffMin > 240) s.autoOffMin = 10;
  s.name[sizeof(s.name) - 1] = 0; s.folder[sizeof(s.folder) - 1] = 0; s.lastPath[sizeof(s.lastPath) - 1] = 0;
}

// ------------------------------------------------------------------------------------------------ Akku
// LiPo unter leichter Last (ca. 30-60 mA). Nur eine Schaetzung.
inline int batteryPercent(float v) {
  static const float V[] = {3.25f, 3.40f, 3.55f, 3.66f, 3.71f, 3.75f, 3.79f, 3.84f, 3.90f, 3.97f, 4.05f, 4.15f};
  static const int P[] = {0, 3, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100};
  if (v <= V[0]) return 0;
  for (int i = 1; i < 12; i++)
    if (v < V[i]) return P[i - 1] + (int)((v - V[i - 1]) / (V[i] - V[i - 1]) * (P[i] - P[i - 1]) + 0.5f);
  return 100;
}
inline int batteryBeeps(int pct) { return pct >= 75 ? 4 : pct >= 50 ? 3 : pct >= 25 ? 2 : 1; }

// ------------------------------------------------------------------------------------------------ CRC32 (wie zlib)
inline uint32_t crc32(uint32_t crc, const uint8_t *p, size_t n) {
  static const uint32_t T[16] = {0x00000000, 0x1DB71064, 0x3B6E20C8, 0x26D930AC, 0x76DC4190, 0x6B6B51F4, 0x4DB26158, 0x5005713C,
                                 0xEDB88320, 0xF00F9344, 0xD6D6A3E8, 0xCB61B38C, 0x9B64C2B0, 0x86D3D2D4, 0xA00AE278, 0xBDBDF21C};
  crc = ~crc;
  while (n--) { crc ^= *p++; crc = (crc >> 4) ^ T[crc & 15]; crc = (crc >> 4) ^ T[crc & 15]; }
  return ~crc;
}

// ------------------------------------------------------------------------------------------------ Klang
// Zwei Kuhschwanzfilter 1. Ordnung (Tiefpass mit Schiebeoperationen, keine Multiplikation im Filter selbst),
// Balance und Mono. Ganzzahlig, ca. 40 Takte je Stereo-Sample.
//   Bass:   y = x + gB * TP_b(x),  TP_b: a = 1/32 + 1/64  (Ecke ca. 340 Hz bei 44,1 kHz)
//   Hoehen: y += gT * (x - TP_t(x)), TP_t: a = 1/4         (Ecke ca. 2 kHz)
// Vorabsenkung um die Haelfte der groessten Anhebung, danach Saettigung auf 16 Bit.
inline float dbToLin(float db) {
  // 10^(db/20) ohne powf (nativ und auf dem RP2040 gleich): exp-Reihe auf ln(10)/20*db
  float x = db * 0.11512925f, t = 1.0f, s = 1.0f;
  for (int i = 1; i < 14; i++) { t *= x / i; s += t; }
  return s;
}

struct Eq {
  int32_t lpB[2] = {0, 0}, lpT[2] = {0, 0};   // Zustand in Q14
  int32_t gB = 0, gT = 0;                    // Q12
  int32_t gL = 4096, gR = 4096;              // Q12 (Balance x Vorabsenkung)
  bool mono = false, active = false;
  void set(int bassDb, int trebleDb, int balance, bool mon) {
    gB = (int32_t)((dbToLin((float)bassDb) - 1.0f) * 4096.0f + (bassDb >= 0 ? 0.5f : -0.5f));
    gT = (int32_t)((dbToLin((float)trebleDb) - 1.0f) * 4096.0f + (trebleDb >= 0 ? 0.5f : -0.5f));
    int boost = bassDb > trebleDb ? bassDb : trebleDb; if (boost < 0) boost = 0;
    float pre = dbToLin(-0.5f * boost);
    float l = pre, r = pre;
    if (balance > 0) l *= dbToLin((float)-balance);
    if (balance < 0) r *= dbToLin((float)balance);
    gL = (int32_t)(l * 4096.0f + 0.5f); gR = (int32_t)(r * 4096.0f + 0.5f);
    mono = mon;
    active = bassDb || trebleDb || balance || mon;
  }
  void reset() { lpB[0] = lpB[1] = lpT[0] = lpT[1] = 0; }
  // ein Kanal, Ergebnis ungesaettigt (int32)
  inline int32_t ch(int c, int32_t x) {
    int32_t x14 = x << 14;                     // |x| <= 32768 -> 2^29, Differenz < 2^31
    int32_t d = x14 - lpB[c]; lpB[c] += (d >> 5) + (d >> 6);
    d = x14 - lpT[c]; lpT[c] += d >> 2;
    int32_t y = x;
    if (gB) y += (int32_t)(((int64_t)(lpB[c] >> 14) * gB) >> 12);
    if (gT) y += (int32_t)(((int64_t)(x - (lpT[c] >> 14)) * gT) >> 12);
    return y;
  }
  inline void process(int32_t &l, int32_t &r) {
    if (!active) return;
    if (mono) { int32_t m = (l + r) >> 1; l = m; r = m; }
    l = ch(0, l); r = ch(1, r);
    l = (int32_t)(((int64_t)l * gL) >> 12); r = (int32_t)(((int64_t)r * gR) >> 12);
  }
};
inline int16_t sat16(int32_t v) { return v > 32767 ? 32767 : (v < -32768 ? -32768 : (int16_t)v); }

// ------------------------------------------------------------------------------------------------ Plattform-Schnittstellen
struct Io {                                    // USB-Seriell
  virtual int readSome(uint8_t *b, int n) = 0; // nicht blockierend, 0 = nichts da
  virtual void write(const uint8_t *b, int n) = 0;
  virtual void flush() = 0;
  virtual uint32_t ms() = 0;
  virtual void idle() = 0;                     // Watchdog, USB bedienen
};

struct DirEnt { char name[256]; bool dir; uint32_t size; };
struct Fsys {                                  // microSD
  virtual bool ready() = 0;                    // Karte eingehaengt (haengt bei Bedarf ein)
  virtual bool exists(const char *p) = 0;
  virtual bool isDir(const char *p) = 0;
  virtual bool mkdir(const char *p) = 0;
  virtual bool remove(const char *p) = 0;
  virtual bool rmdir(const char *p) = 0;
  virtual bool rename(const char *a, const char *b) = 0;
  virtual bool listBegin(const char *p) = 0;
  virtual bool listNext(DirEnt &e) = 0;
  virtual void listEnd() = 0;
  virtual bool wopen(const char *p) = 0;
  virtual int wwrite(const uint8_t *b, int n) = 0;
  virtual bool wclose() = 0;
  virtual bool ropen(const char *p, uint32_t &size) = 0;
  virtual int rread(uint8_t *b, int n) = 0;
  virtual void rclose() = 0;
  virtual bool space(uint64_t &total, uint64_t &freeB, int &fat, bool countFree) = 0;
};

struct Json;
struct Host {                                  // Geraetezustand (Player)
  virtual void statusFields(Json &j) = 0;
  virtual void cardTakeover() = 0;             // Musik stoppen, Karte fuer Dateizugriff freigeben
  virtual bool isPlaying() = 0;
  virtual void filesChanged() = 0;             // Bibliothek beim naechsten Abspielen neu einlesen
  virtual int trackCount() = 0;
  virtual const char *track(int i) = 0;
  virtual bool action(const char *verb, int arg, const char *&err) = 0;
  virtual int rescan() = 0;
  virtual Settings &settings() = 0;
  virtual void settingsChanged() = 0;
  virtual void bootloader() = 0;
  virtual void reboot() = 0;
  virtual const char *chipId() = 0;
};

// ------------------------------------------------------------------------------------------------ JSON-Ausgabe (gepuffert)
// Jede Antwortzeile traegt "re":"<BEFEHL>", damit die App verspaetete Antworten erkennt und verwirft (ab 2.0.1).
inline char g_re[12] = "";
struct Json {
  Io &io; char buf[256]; int n = 0; bool first[8]; int depth = 0;
  explicit Json(Io &i) : io(i) {}
  void raw(const char *s, int len) { while (len--) { if (n == (int)sizeof(buf)) flush(); buf[n++] = *s++; } }
  void raw(const char *s) { raw(s, (int)strlen(s)); }
  void flush() { if (n) io.write((const uint8_t *)buf, n); n = 0; }
  void sep() { if (depth > 0) { if (!first[depth]) raw(","); first[depth] = false; } }
  void str(const char *s) {
    raw("\"");
    for (; *s; s++) {
      unsigned char c = (unsigned char)*s;
      if (c == '"' || c == '\\') { char e[2] = {'\\', (char)c}; raw(e, 2); }
      else if (c < 0x20) { char e[8]; snprintf(e, sizeof e, "\\u%04x", c); raw(e); }
      else raw((const char *)&c, 1);
    }
    raw("\"");
  }
  void key(const char *k) { sep(); str(k); raw(":"); }
  void open(char c) { raw(&c, 1); depth++; first[depth] = true; }
  void close(char c) { raw(&c, 1); depth--; }
  void beginLine() { raw("="); open('{'); if (g_re[0]) k("re", g_re); }
  void endLine() { close('}'); raw("\n"); flush(); io.flush(); }
  Json &k(const char *kk, const char *v) { key(kk); str(v); return *this; }
  Json &k(const char *kk, long v) { key(kk); char t[16]; snprintf(t, sizeof t, "%ld", v); raw(t); return *this; }
  Json &ku(const char *kk, unsigned long long v) { key(kk); char t[24]; snprintf(t, sizeof t, "%llu", v); raw(t); return *this; }
  Json &kf(const char *kk, float v, int dec) { key(kk); char t[24]; snprintf(t, sizeof t, "%.*f", dec, (double)v); raw(t); return *this; }
  Json &kb(const char *kk, bool v) { key(kk); raw(v ? "true" : "false"); return *this; }
  void item(const char *s) { sep(); str(s); }
  void objOpen() { sep(); open('{'); }
  void arr(const char *kk) { key(kk); open('['); }
};

inline void settingsJson(Json &j, const Settings &s) {
  j.key("set"); j.open('{');
  j.k("vol", (long)s.vol).k("volMax", (long)s.volMax).k("volStart", (long)s.volStart)
   .k("bass", (long)s.bass).k("treble", (long)s.treble).k("balance", (long)s.balance)
   .kb("mono", s.mono).kb("shuffle", s.shuffle).kb("resume", s.resume).kb("beeps", s.beeps).kb("ledPlay", s.ledPlay)
   .k("autoOff", (long)s.autoOffMin).k("name", s.name).k("folder", s.folder);
  j.close('}');
  j.key("stats"); j.open('{');
  j.ku("playSec", s.playSec).ku("powerOns", s.powerOns).ku("uploads", s.uploads);
  j.close('}');
}

// SET <key> <wert>: true = ok, sonst err
inline bool parseBool(const char *v, bool &out) {
  if (!strcmp(v, "1") || !strcmp(v, "true") || !strcmp(v, "on")) { out = true; return true; }
  if (!strcmp(v, "0") || !strcmp(v, "false") || !strcmp(v, "off")) { out = false; return true; }
  return false;
}
inline bool parseInt(const char *v, int &out) {
  if (!*v) return false;
  char *e; long x = strtol(v, &e, 10);
  if (*e) return false;
  out = (int)x; return true;
}

inline bool applySetting(Settings &s, const char *key, const char *val, const char *&err) {
  int i; bool b;
  struct R { const char *k; int lo, hi; int8_t *p8; uint16_t *p16; };
  R ranges[] = {{"volMax", 1, VOL_STEPS, &s.volMax, nullptr}, {"vol", 1, VOL_STEPS, &s.vol, nullptr},
                {"volStart", 0, VOL_STEPS, &s.volStart, nullptr}, {"bass", -6, 9, &s.bass, nullptr},
                {"treble", -6, 6, &s.treble, nullptr}, {"balance", -10, 10, &s.balance, nullptr},
                {"autoOff", 0, 240, nullptr, &s.autoOffMin}};
  for (auto &r : ranges) {
    if (strcmp(key, r.k)) continue;
    if (!parseInt(val, i)) { err = "Zahl erwartet"; return false; }
    if (i < r.lo || i > r.hi) { err = "außerhalb des Bereichs"; return false; }
    if (r.p8) *r.p8 = (int8_t)i; else *r.p16 = (uint16_t)i;
    if (s.vol > s.volMax) s.vol = s.volMax;
    if (s.volStart > s.volMax) s.volStart = s.volMax;
    return true;
  }
  struct B { const char *k; uint8_t *p; };
  B bools[] = {{"mono", &s.mono}, {"shuffle", &s.shuffle}, {"resume", &s.resume}, {"beeps", &s.beeps}, {"ledPlay", &s.ledPlay}};
  for (auto &x : bools) {
    if (strcmp(key, x.k)) continue;
    if (!parseBool(val, b)) { err = "0 oder 1 erwartet"; return false; }
    *x.p = b; return true;
  }
  if (!strcmp(key, "name")) {
    if (strlen(val) >= sizeof(s.name)) { err = "Name zu lang (max. 23)"; return false; }
    strcpy(s.name, val); return true;
  }
  if (!strcmp(key, "folder")) {
    if (strlen(val) >= sizeof(s.folder)) { err = "Pfad zu lang"; return false; }
    if (val[0] && val[0] != '/') { err = "Pfad muss mit / beginnen"; return false; }
    strcpy(s.folder, val);
    size_t l = strlen(s.folder); if (l > 1 && s.folder[l - 1] == '/') s.folder[l - 1] = 0;
    if (!strcmp(s.folder, "/")) s.folder[0] = 0;
    return true;
  }
  err = "unbekannte Einstellung"; return false;
}

// ------------------------------------------------------------------------------------------------ Pfade
// erlaubt: /a/b.mp3 ; '\' wird zu '/', doppelte '/' entfernt, kein "..", max. 200 Zeichen
inline bool normPath(const char *in, char *out, size_t cap) {
  size_t o = 0;
  if (cap < 2) return false;
  out[o++] = '/';
  for (const char *p = in; *p; p++) {
    char c = *p == '\\' ? '/' : *p;
    if ((unsigned char)c < 0x20) return false;
    if (c == '/' && out[o - 1] == '/') continue;
    if (o + 1 >= cap || o >= 200) return false;
    out[o++] = c;
  }
  if (o > 1 && out[o - 1] == '/') o--;
  out[o] = 0;
  // ".."- und "."-Segmente verbieten
  for (char *s = out; *s; ) {
    char *e = strchr(s + 1, '/'); size_t len = e ? (size_t)(e - s - 1) : strlen(s + 1);
    if ((len == 2 && s[1] == '.' && s[2] == '.') || (len == 1 && s[1] == '.')) return false;
    if (!e) break;
    s = e;
  }
  return true;
}

// ------------------------------------------------------------------------------------------------ Protokoll
struct Proto {
  Io &io; Fsys &fs; Host &host;
  char line[400]; int len = 0; bool overflow = false;
  uint32_t lastRx = 0;
  static const int CHUNK = 16384;
  uint8_t buf[4096];
  bool connectedOnce = false;

  Proto(Io &i, Fsys &f, Host &h) : io(i), fs(f), host(h) {}

  // regelmaessig aufrufen; liest vorhandene Zeichen, fuehrt vollstaendige Befehle aus
  void poll() {
    uint8_t b[64];
    for (int guard = 0; guard < 8; guard++) {
      int n = io.readSome(b, sizeof b);
      if (n <= 0) return;
      lastRx = io.ms();
      for (int i = 0; i < n; i++) {
        char c = (char)b[i];
        if (c == '\r') continue;
        if (c == '\n') {
          line[len] = 0;
          if (!overflow && len) exec(line);
          else if (overflow) err("Zeile zu lang");
          len = 0; overflow = false;
          // Rest des Lesepuffers gehoert evtl. schon zu PUT-Daten -> nach exec() nichts mehr aus b verwenden
          if (i + 1 < n) { /* Befehle kommen immer einzeln; uebrige Bytes verwerfen waere falsch */ carry(b + i + 1, n - i - 1); }
          return;
        }
        if (len < (int)sizeof(line) - 1) line[len++] = c; else overflow = true;
      }
    }
  }
  // Zeichen, die nach einem Zeilenende im selben Paket kamen (z. B. zwei Befehle schnell hintereinander)
  void carry(const uint8_t *b, int n) {
    for (int i = 0; i < n; i++) {
      char c = (char)b[i];
      if (c == '\r') continue;
      if (c == '\n') { line[len] = 0; if (!overflow && len) exec(line); len = 0; overflow = false; continue; }
      if (len < (int)sizeof(line) - 1) line[len++] = c; else overflow = true;
    }
  }

  void ok() { Json j(io); j.beginLine(); j.kb("ok", true); j.endLine(); }
  void err(const char *e) { Json j(io); j.beginLine(); j.kb("ok", false).k("err", e); j.endLine(); }
  void ackLine(uint32_t got) { char t[16]; int n = snprintf(t, sizeof t, "+%lu\n", (unsigned long)got); io.write((const uint8_t *)t, n); io.flush(); }

  static char *word(char *&p) {                 // naechstes Wort (durch Leerzeichen getrennt)
    while (*p == ' ') p++;
    char *s = p;
    while (*p && *p != ' ') p++;
    if (*p) *p++ = 0;
    return s;
  }

  bool needCard(bool takeover) {             // takeover: Musik anhalten (Schreiben / lange Lesezugriffe)
    if (takeover) host.cardTakeover();
    if (!fs.ready()) { err("keine Karte"); return false; }
    return true;
  }

  bool mkdirs(const char *path, bool includeLast) {  // alle Elternordner anlegen
    char t[210]; strncpy(t, path, sizeof t); t[sizeof t - 1] = 0;
    for (char *p = t + 1; *p; p++) {
      if (*p != '/') continue;
      *p = 0;
      if (!fs.isDir(t) && !fs.mkdir(t)) return false;
      *p = '/';
    }
    if (includeLast && !fs.isDir(t) && !fs.mkdir(t)) return false;
    return true;
  }

  bool rmTree(const char *path, int depth = 0) {
    if (!fs.isDir(path)) return fs.remove(path);
    if (depth > 8) return false;
    for (int guard = 0; guard < 5000; guard++) {
      DirEnt e; bool any = false;
      if (!fs.listBegin(path)) return false;
      any = fs.listNext(e);
      fs.listEnd();
      if (!any) break;
      char sub[300]; snprintf(sub, sizeof sub, "%s/%s", strcmp(path, "/") ? path : "", e.name);
      if (!rmTree(sub, depth + 1)) return false;
      io.idle();
    }
    return strcmp(path, "/") ? fs.rmdir(path) : true;
  }

  void exec(char *l) {
    char *p = l;
    char *cmd = word(p);
    for (char *c = cmd; *c; c++) if (*c >= 'a' && *c <= 'z') *c -= 32;
    connectedOnce = true;
    strncpy(g_re, cmd, sizeof(g_re) - 1); g_re[sizeof(g_re) - 1] = 0;

    if (!strcmp(cmd, "HELLO")) {
      Json j(io); j.beginLine();
      j.kb("ok", true).k("dev", AM_DEVICE).k("fw", AM_FW_VERSION).k("proto", (long)AM_PROTO)
       .k("id", host.chipId()).k("name", host.settings().name);
      j.endLine(); return;
    }
    if (!strcmp(cmd, "STATUS")) { Json j(io); j.beginLine(); j.kb("ok", true); host.statusFields(j); j.endLine(); return; }
    if (!strcmp(cmd, "GET")) { Json j(io); j.beginLine(); j.kb("ok", true); settingsJson(j, host.settings()); j.endLine(); return; }
    if (!strcmp(cmd, "SET")) {
      char *key = word(p);
      while (*p == ' ') p++;
      const char *e = nullptr;
      Settings tmp = host.settings();
      if (!applySetting(tmp, key, p, e)) { err(e); return; }
      bool folderChanged = strcmp(tmp.folder, host.settings().folder) != 0;
      host.settings() = tmp;
      host.settingsChanged();
      if (folderChanged) host.filesChanged();
      Json j(io); j.beginLine(); j.kb("ok", true); settingsJson(j, host.settings()); j.endLine(); return;
    }
    if (!strcmp(cmd, "FACTORY")) {
      defaults(host.settings(), true); host.settingsChanged(); host.filesChanged();
      Json j(io); j.beginLine(); j.kb("ok", true); settingsJson(j, host.settings()); j.endLine(); return;
    }
    if (!strcmp(cmd, "CMD")) {
      char *verb = word(p); char *a = word(p);
      int arg = 0; if (*a && !parseInt(a, arg)) { err("Zahl erwartet"); return; }
      const char *e = "unbekannter Befehl";
      if (host.action(verb, arg, e)) ok(); else err(e);
      return;
    }
    if (!strcmp(cmd, "TRACKS")) {
      Json j(io); j.beginLine(); j.kb("ok", true); j.arr("tracks");
      int n = host.trackCount();
      for (int i = 0; i < n; i++) { j.item(host.track(i)); if ((i & 31) == 31) io.idle(); }
      j.close(']'); j.endLine(); return;
    }
    if (!strcmp(cmd, "RESCAN")) {
      if (!needCard(true)) return;
      int n = host.rescan();
      Json j(io); j.beginLine(); j.kb("ok", true).k("tracks", (long)n); j.endLine(); return;
    }
    if (!strcmp(cmd, "CARD")) {                // freien Platz zaehlen dauert -> nur, wenn keine Musik laeuft
      if (!needCard(false)) return;
      bool quick = host.isPlaying();
      uint64_t t = 0, f = 0; int fat = 0;
      if (!fs.space(t, f, fat, !quick)) { err("Karte nicht lesbar"); return; }
      Json j(io); j.beginLine(); j.kb("ok", true).ku("total", t).k("fat", (long)fat);
      if (!quick) j.ku("free", f);
      j.endLine(); return;
    }
    char path[210];
    if (!strcmp(cmd, "LS")) {
      while (*p == ' ') p++;
      if (!normPath(p, path, sizeof path)) { err("ungültiger Pfad"); return; }
      if (!needCard(false)) return;
      if (!fs.isDir(path) || !fs.listBegin(path)) { err("Ordner nicht gefunden"); return; }
      Json j(io); j.beginLine(); j.kb("ok", true).k("path", path); j.arr("items");
      DirEnt e; int cnt = 0;
      while (fs.listNext(e)) {
        if (e.name[0] == '.' || !strcmp(e.name, "System Volume Information")) continue;
        j.objOpen(); j.k("n", e.name); if (e.dir) j.kb("d", true); else j.ku("s", e.size); j.close('}');
        if ((++cnt & 15) == 0) io.idle();
      }
      fs.listEnd();
      j.close(']'); j.endLine(); return;
    }
    if (!strcmp(cmd, "MKDIR")) {
      while (*p == ' ') p++;
      if (!normPath(p, path, sizeof path) || !strcmp(path, "/")) { err("ungültiger Pfad"); return; }
      if (!needCard(true)) return;
      if (!mkdirs(path, true)) { err("Ordner anlegen fehlgeschlagen"); return; }
      ok(); return;
    }
    if (!strcmp(cmd, "RM")) {
      while (*p == ' ') p++;
      if (!normPath(p, path, sizeof path) || !strcmp(path, "/")) { err("ungültiger Pfad"); return; }
      if (!needCard(true)) return;
      if (!fs.exists(path)) { err("nicht gefunden"); return; }
      bool r = rmTree(path);
      host.filesChanged();
      if (r) ok(); else err("Löschen fehlgeschlagen");
      return;
    }
    if (!strcmp(cmd, "MV")) {
      while (*p == ' ') p++;
      char *tab = strchr(p, '\t');
      if (!tab) { err("Format: MV von<TAB>nach"); return; }
      *tab = 0;
      char to[210];
      if (!normPath(p, path, sizeof path) || !normPath(tab + 1, to, sizeof to) || !strcmp(path, "/") || !strcmp(to, "/")) { err("ungültiger Pfad"); return; }
      if (!needCard(true)) return;
      if (!fs.exists(path)) { err("nicht gefunden"); return; }
      if (fs.exists(to)) { err("Ziel existiert schon"); return; }
      if (!mkdirs(to, false) || !fs.rename(path, to)) { err("Umbenennen fehlgeschlagen"); return; }
      host.filesChanged();
      ok(); return;
    }
    if (!strcmp(cmd, "PUT")) { put(p); return; }
    if (!strcmp(cmd, "GETF")) { getf(p); return; }
    if (!strcmp(cmd, "BOOTSEL")) { ok(); io.flush(); host.bootloader(); return; }
    if (!strcmp(cmd, "REBOOT")) { ok(); io.flush(); host.reboot(); return; }
    err("unbekannter Befehl");
  }

  // Datei empfangen: PUT <groesse> <crc32hex> <pfad>
  void put(char *p) {
    char *sz = word(p); char *cs = word(p);
    while (*p == ' ') p++;
    char path[210], part[220];
    char *e1, *e2;
    unsigned long size = strtoul(sz, &e1, 10), want = strtoul(cs, &e2, 16);
    if (!*sz || *e1 || !*cs || *e2) { err("Format: PUT größe crc pfad"); return; }
    if (!normPath(p, path, sizeof path) || !strcmp(path, "/")) { err("ungültiger Pfad"); return; }
    if (!needCard(true)) return;
    if (fs.isDir(path)) { err("Ordner mit diesem Namen existiert"); return; }
    snprintf(part, sizeof part, "%s.part", path);
    if (!mkdirs(path, false)) { err("Ordner anlegen fehlgeschlagen"); return; }
    if (fs.exists(part)) fs.remove(part);
    if (!fs.wopen(part)) { err("Datei anlegen fehlgeschlagen"); return; }
    { Json j(io); j.beginLine(); j.kb("ok", true).k("chunk", (long)CHUNK); j.endLine(); }

    uint32_t got = 0, inChunk = 0, crc = 0, last = io.ms();
    const char *fail = nullptr;
    while (got < size) {
      int want_n = (int)(size - got); if (want_n > (int)sizeof buf) want_n = sizeof buf;
      if ((int)(CHUNK - inChunk) < want_n) want_n = CHUNK - inChunk;
      int n = io.readSome(buf, want_n);
      if (n > 0) {
        if (!fail) {
          crc = crc32(crc, buf, n);
          if (fs.wwrite(buf, n) != n) fail = "Schreiben fehlgeschlagen (Karte voll?)";
        }
        got += n; inChunk += n; last = io.ms();
        if (inChunk == (uint32_t)CHUNK || got == size) {
          inChunk = 0;
          if (fail) break;                       // Block ist vollstaendig gelesen -> Fehler melden
          ackLine(got);
        }
      } else {
        if (io.ms() - last > 5000) { fail = "Zeitüberschreitung"; break; }
        io.idle();
      }
    }
    bool closed = fs.wclose();
    if (!fail && !closed) fail = "Schließen fehlgeschlagen";
    if (!fail && crc != want) fail = "Prüfsumme falsch";
    if (fail) {
      fs.remove(part);
      if (!strcmp(fail, "Zeitüberschreitung")) drain();
      err(fail); return;
    }
    if (fs.exists(path)) fs.remove(path);
    if (!fs.rename(part, path)) { fs.remove(part); err("Umbenennen fehlgeschlagen"); return; }
    host.settings().uploads++;
    host.filesChanged();
    ok();
  }

  // nach einem Abbruch: alles verwerfen, bis 300 ms Ruhe
  void drain() {
    uint32_t last = io.ms();
    while (io.ms() - last < 300) { if (io.readSome(buf, sizeof buf) > 0) last = io.ms(); else io.idle(); }
    len = 0; overflow = false;
  }

  // Datei senden: GETF <pfad>
  void getf(char *p) {
    while (*p == ' ') p++;
    char path[210];
    if (!normPath(p, path, sizeof path)) { err("ungültiger Pfad"); return; }
    if (!needCard(true)) return;
    uint32_t size = 0;
    if (fs.isDir(path) || !fs.ropen(path, size)) { err("Datei nicht gefunden"); return; }
    { Json j(io); j.beginLine(); j.kb("ok", true).ku("size", size); j.endLine(); }
    uint32_t sent = 0, crc = 0; bool rdErr = false;
    while (sent < size) {
      int n = fs.rread(buf, sizeof buf);
      if (n <= 0) {                              // Lesefehler: angekuendigte Laenge trotzdem einhalten, dann Fehler melden
        rdErr = true; memset(buf, 0, sizeof buf); n = (int)((size - sent) < sizeof buf ? (size - sent) : sizeof buf);
      }
      if (sent + n > size) n = size - sent;
      crc = crc32(crc, buf, n);
      io.write(buf, n); sent += n; io.idle();
    }
    fs.rclose(); io.flush();
    if (rdErr) { err("Lesefehler auf der Karte"); return; }
    char t[12]; snprintf(t, sizeof t, "%08lx", (unsigned long)crc);
    Json j(io); j.beginLine(); j.kb("ok", true).k("crc", t); j.endLine();
  }
};

}  // namespace am
