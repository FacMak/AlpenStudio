// AlpenMesh Light 2 OS - Geraeteteil (Player, Tasten, Strom, USB-Anbindung). Basis: Light Mini Firmware Rev C6.
#include <Arduino.h>
#include <SPI.h>
#include <SD.h>
#include <SDFS.h>
#include <EEPROM.h>
#include <vector>
#include <algorithm>
#include "AudioFileSourceSD.h"
#include "AudioGeneratorMP3.h"
#include "AudioOutputI2S.h"
#include "AudioFileSourceBuffer.h"
#include <tusb.h>
#include "USB.h"
#include "CoreMutex.h"
#include "hardware/clocks.h"
#include "hardware/pll.h"
#include "hardware/xosc.h"
#include "hardware/gpio.h"
#include "hardware/watchdog.h"
#include "amlib.h"

// ---------------------------------------------------------------- Pins (hardware/scripts/design.py, unveraendert)
const int P_SD_SCK = 10, P_SD_MOSI = 11, P_SD_MISO = 12, P_SD_CS = 13;   // SPI1
const int P_SD_DET = 14;          // Low = Karte steckt (Schalter im Kartenhalter, R10 10k nach 3,3 V)
const int P_VBUS = 17;            // High = USB angesteckt (Teiler 100k/100k)
const int P_I2S_BCLK = 20, P_I2S_LRCK = 21, P_I2S_DATA = 22;
const int P_AMP_EN = 23;          // High = beide Verstaerker an
const int P_LED = 24;             // Status-LED (D1)
const int P_BTN_DN = 25;          // Low = gedrueckt (interner Pull-up)
const int P_VBAT = 26;            // ADC0, Teiler 1M/1M + 100 nF
const int P_BTN_PLAY = 27;        // High = gedrueckt (Taste legt den Akku an den Teiler 47k/100k)
const int P_HOLD = 28;            // High = Spannungsregler bleibt an
const int P_BTN_UP = 29;          // Low = gedrueckt (interner Pull-up)

// ---------------------------------------------------------------- feste Werte
const float GAIN_MAX = 0.78f;     // ca. -2,1 dBFS
const float VOL_MIN_DB = -54.0f;
const uint32_t LONG_MS = 700, OFF_MS = 2000, ON_HOLD_MS = 800, SAVE_DELAY_MS = 3000;
const uint32_t COMBO_SHORT_MAX = 1500, LOWBAT_REPEAT_MS = 5UL * 60UL * 1000UL, APP_ACTIVE_MS = 15000;
const float VBAT_LOW = 3.40f, VBAT_OFF = 3.25f;
const size_t MAX_TRACKS = 1000;
const uint32_t READ_BUF_BYTES = 16 * 1024;
const uint32_t OLD_MAGIC_C6 = 0xA1E50003;
const uint32_t WAKE_MAGIC = 0xA1E5D0A7;   // watchdog scratch[0]: Neustart nach dem Aufwachen, kein Absturz
const uint32_t SLEEP_AFTER_MS = 5000;

// ---------------------------------------------------------------- Audio-Ausgang: Klang + feine Lautstaerke + Pieptoene
class AudioOut : public AudioOutputI2S {
public:
  volatile int32_t volQ15 = 0;
  am::Eq eq;
  bool havePending = false;
  int16_t pend[2] = {0, 0};
  void setVolume(float g) { volQ15 = (int32_t)(g * 32768.0f + 0.5f); }
  int rate() const { return hertz ? hertz : 44100; }
  bool running() const { return i2sOn; }
  // Der MP3-Dekoder wiederholt ein abgewiesenes Sample -> Filter nur einmal je Sample rechnen
  bool ConsumeSample(int16_t sample[2]) override {
    if (!havePending) {
      int32_t l = sample[0], r = sample[1];
      eq.process(l, r);
      pend[0] = am::sat16((int32_t)(((int64_t)l * volQ15) >> 15));
      pend[1] = am::sat16((int32_t)(((int64_t)r * volQ15) >> 15));
      havePending = true;
    }
    if (!AudioOutputI2S::ConsumeSample(pend)) return false;
    havePending = false;
    return true;
  }
  bool rawSample(int16_t s[2]) {                     // Pieptoene: ohne Klang/Lautstaerke
    if (havePending) { if (!AudioOutputI2S::ConsumeSample(pend)) return false; havePending = false; }
    return AudioOutputI2S::ConsumeSample(s);
  }
  bool SetChannels(int) override { return AudioOutputI2S::SetChannels(2); }   // Mono verdoppelt der Dekoder selbst
  bool begin() override {
    if (!i2sOn) i2s.setBuffers(16, 256);             // ca. 93 ms bei 44,1 kHz (Rev C3)
    return AudioOutputI2S::begin();
  }
};

AudioGeneratorMP3 *mp3 = nullptr;
AudioFileSourceSD *file = nullptr;
AudioFileSourceBuffer *buff = nullptr;
AudioOut *out = nullptr;
std::vector<String> tracks;
std::vector<uint16_t> order;
int opos = 0;

am::Settings S;
static_assert(sizeof(am::Settings) == 316, "Settings-Layout");
static_assert(sizeof(am::Settings) <= 1024, "EEPROM zu klein");
int cur = 0;
bool playing = false, lowBat = false, cardOk = false, ampsOn = false, sdMounted = false;
bool detValid = false, libDirty = false, folderMissing = false, isOff = false;
uint32_t lastActivity = 0, saveDue = 0, comboT0 = 0, lastCmd = 0, lowBeepAt = 0, bootMs = 0;
int lowCount = 0;
float vbatLast = 0;
int16_t sineTab[64];
// Diagnose (ab 2.0.1): laengste Pause zwischen zwei USB-Abfragen und was davor lief
const char *phase = "start", *lagPhase = "";
uint32_t lastSvc = 0, lagMax = 0;
const char *resetReason = "?";
bool wasDtr = false;
inline void setPhase(const char *p) { phase = p; }

struct Btn { int pin; bool activeHigh; bool down; uint32_t t0; bool longDone; };
Btn bPlay{P_BTN_PLAY, true, false, 0, false}, bUp{P_BTN_UP, false, false, 0, false}, bDn{P_BTN_DN, false, false, 0, false};
enum Ev { NONE, SHORT, LONG };
enum Act { A_NONE, A_PLAY, A_PAUSE, A_TOGGLE, A_NEXT, A_PREV, A_TRACK, A_OFF, A_ON, A_BEEP };
volatile int pendAct = A_NONE, pendArg = 0;

// Vorwaertsdeklarationen
void powerOff(bool beep = true);
bool playFrom(int i, int dir = 1, uint32_t startPos = 0);
bool mountCard();
void serviceUsb();
void batteryAnnounce();

// ---------------------------------------------------------------- Helfer
void amps(bool on) { digitalWrite(P_AMP_EN, on ? HIGH : LOW); ampsOn = on; }
float gainFor(int v) {
  float x = (float)(v - 1) / (am::VOL_STEPS - 1);
  return GAIN_MAX * powf(10.0f, VOL_MIN_DB * (1.0f - x) / 20.0f);
}
float vbat() { uint32_t s = 0; for (int i = 0; i < 8; i++) s += analogRead(P_VBAT); vbatLast = s / 8.0f / 4095.0f * 3.3f * 2.0f; return vbatLast; }
bool usb() { return digitalRead(P_VBUS) == HIGH; }
bool playDown() { return digitalRead(P_BTN_PLAY) == HIGH; }
void led(bool on) { digitalWrite(P_LED, on ? HIGH : LOW); }
bool appActive() { return tud_cdc_connected() || (lastCmd && millis() - lastCmd < APP_ACTIVE_MS); }
void applyAudioSettings() {
  if (!out) return;
  out->setVolume(gainFor(S.vol));
  out->eq.set(S.bass, S.treble, S.balance, S.mono);
}
void stopAudio() { if (mp3 && mp3->isRunning()) mp3->stop(); }

uint32_t curPos() {                         // Byte-Position, die gerade zu hoeren ist (ca.)
  if (!file || !mp3 || !mp3->isRunning()) return 0;
  uint32_t p = file->getPos(), lag = buff ? buff->getFillLevel() : 0;
  return p > lag ? p - lag : 0;
}

// Flash schreiben haelt den Prozessor kurz an -> nur in der Pause oder zwischen zwei Liedern
void saveNow() {
  setPhase("speichern");
  if (cur >= 0 && cur < (int)tracks.size()) {
    strncpy(S.lastPath, tracks[cur].c_str(), sizeof(S.lastPath) - 1);
    S.lastPos = (mp3 && mp3->isRunning()) ? curPos() : S.lastPos;
  }
  am::Settings old; EEPROM.get(0, old);
  saveDue = 0;
  if (!memcmp(&old, &S, sizeof S)) return;
  EEPROM.put(0, S); EEPROM.commit();
  Serial.printf("gespeichert: %s @%lu, Lautstärke %d\n", S.lastPath, (unsigned long)S.lastPos, S.vol);
}
void saveLater() { saveDue = millis() + SAVE_DELAY_MS; if (!saveDue) saveDue = 1; }

void blink(int n, int ms) { for (int i = 0; i < n; i++) { led(true); delay(ms); led(false); delay(ms); rp2040.wdt_reset(); } }

// ---------------------------------------------------------------- Pieptoene
// laufen ueber denselben I2S-Ausgang; Musik in der Warteschlange (ca. 90 ms) spielt davor zu Ende
float beepAmp() { return gainFor(am::clampi(S.vol, 6, 16)) * 0.35f; }
void toneOut(int hz, int ms, float amp) {
  if (!out) return;
  if (!out->running()) { out->SetRate(44100); out->begin(); }
  int rate = out->rate();
  int n = rate * ms / 1000, fade = rate / 200;              // 5 ms ein-/ausblenden (kein Knacken)
  uint32_t ph = 0, inc = (uint32_t)(((uint64_t)hz << 32) / rate);
  int32_t a = (int32_t)(amp * 32767.0f);
  for (int i = 0; i < n; i++) {
    int32_t env = i < fade ? (i * 256 / fade) : (n - i < fade ? ((n - i) * 256 / fade) : 256);
    int16_t v = (int16_t)((sineTab[ph >> 26] * a / 32767) * env / 256);
    int16_t s[2] = {v, v};
    uint32_t t0 = millis();
    while (!out->rawSample(s)) { if (millis() - t0 > 200) return; }
    ph += inc;
  }
}
void silenceOut(int ms) { if (!out || !out->running()) { delay(ms); return; } toneOut(1000, ms, 0.0f); }
// Folge von Toenen spielen; Verstaerker kurz einschalten, falls aus (Pause)
void beeps(const int *hz, const int *ms, int n, bool force = false) {
  if (!S.beeps && !force) return;
  setPhase("pieptoene");
  bool wasOn = ampsOn;
  if (!wasOn) { amps(true); delay(5); }
  float a = beepAmp();
  for (int i = 0; i < n; i++) { if (hz[i]) toneOut(hz[i], ms[i], a); else silenceOut(ms[i]); rp2040.wdt_reset(); }
  if (!wasOn) { silenceOut(110); amps(false); }             // Puffer leerspielen, dann aus
}
void beepOn()  { int h[] = {880, 0, 1320}, m[] = {70, 30, 90}; beeps(h, m, 3); }
void beepOff() { int h[] = {1320, 0, 880}, m[] = {70, 30, 120}; beeps(h, m, 3); }
void beepLimit() { int h[] = {2000}, m[] = {25}; beeps(h, m, 1); }
void beepLow() { int h[] = {600, 0, 600, 0, 600}, m[] = {120, 90, 120, 90, 120}; beeps(h, m, 5); }
void beepCard() { int h[] = {400}, m[] = {300}; beeps(h, m, 1); }
void batteryAnnounce() {
  int k = am::batteryBeeps(am::batteryPercent(vbat()));
  int h[9], m[9], n = 0;
  for (int i = 0; i < k; i++) { if (i) { h[n] = 0; m[n++] = 160; } h[n] = 1500; m[n++] = 110; }
  beeps(h, m, n, true);                                     // auf Wunsch immer hoerbar
  Serial.printf("Akkuansage: %d Toene (%.2f V)\n", k, vbatLast);
}

// ---------------------------------------------------------------- Schlafen am Ladegeraet (Rev C2, unveraendert)
void sleepUntilButton() {
  Serial.println("Ladegerät ohne PC -> schlafen bis Tastendruck");
  Serial.flush();
  delay(50);
  led(false);
  noInterrupts();
  hw_clear_bits(&watchdog_hw->ctrl, WATCHDOG_CTRL_ENABLE_BITS);
  const uint32_t f = 12 * MHZ;
  clock_configure(clk_ref, CLOCKS_CLK_REF_CTRL_SRC_VALUE_XOSC_CLKSRC, 0, f, f);
  clock_configure(clk_sys, CLOCKS_CLK_SYS_CTRL_SRC_VALUE_CLK_REF, 0, f, f);
  clock_stop(clk_usb);
  clock_stop(clk_adc);
  clock_configure(clk_peri, 0, CLOCKS_CLK_PERI_CTRL_AUXSRC_VALUE_CLK_SYS, f, f);
  pll_deinit(pll_sys);
  pll_deinit(pll_usb);
  gpio_set_dormant_irq_enabled(P_BTN_PLAY, GPIO_IRQ_EDGE_RISE, true);
  gpio_set_dormant_irq_enabled(P_BTN_UP, GPIO_IRQ_EDGE_FALL, true);
  gpio_set_dormant_irq_enabled(P_BTN_DN, GPIO_IRQ_EDGE_FALL, true);
  xosc_dormant();
  watchdog_hw->scratch[0] = WAKE_MAGIC;
  watchdog_reboot(0, 0, 1);
  while (true) tight_loop_contents();
}

// ---------------------------------------------------------------- Shuffle (Rev C6)
void buildOrder(int first) {
  int n = (int)tracks.size();
  order.resize(n);
  for (int i = 0; i < n; i++) order[i] = i;
  for (int i = n - 1; i > 0; i--) { int j = rp2040.hwrand32() % (uint32_t)(i + 1); std::swap(order[i], order[j]); }
  for (int i = 0; i < n; i++) if (order[i] == first) { std::swap(order[0], order[i]); break; }
  opos = 0;
}
int stepIndex(int dir) {
  int n = (int)tracks.size();
  if (n == 0) return 0;
  if (!S.shuffle) return ((cur + dir) % n + n) % n;
  if ((int)order.size() != n || order[opos] != cur) buildOrder(cur);
  opos += dir;
  if (opos >= n) {
    int last = cur;
    buildOrder(-1);
    if (n > 1 && order[0] == last) std::swap(order[0], order[n - 1]);
    opos = 0;
  }
  if (opos < 0) opos = 0;
  return order[opos];
}

// ---------------------------------------------------------------- Karte
bool cardPulled() {
  static uint32_t tHigh = 0;
  if (!detValid) return false;
  if (digitalRead(P_SD_DET) == LOW) { tHigh = 0; return false; }
  uint32_t now = millis();
  if (!tHigh) tHigh = now ? now : 1;
  return now - tHigh > 30;
}

bool sdBegin() {
  SD.end();
  sdMounted = SD.begin(P_SD_CS, SD_SCK_MHZ(20), SPI1);
  return sdMounted;
}

void scanDir(File dir, const String &path) {
  while (tracks.size() < MAX_TRACKS) {
    File f = dir.openNextFile();
    if (!f) break;
    String name = f.name();
    if (name.startsWith(".") || name.startsWith("System Volume")) { f.close(); continue; }
    String full = path + "/" + name;
    if (f.isDirectory()) scanDir(f, full);
    else {
      String low = name; low.toLowerCase();
      if (low.endsWith(".mp3")) tracks.push_back(full);
    }
    f.close();
    rp2040.wdt_reset();
  }
}

int findTrack(const char *path) {
  for (int i = 0; i < (int)tracks.size(); i++) if (tracks[i] == path) return i;
  return -1;
}

// Karte einlesen (nur der gewaehlte Ordner, sonst alles). true = mindestens eine MP3
bool mountCard() {
  setPhase("karte einlesen");
  stopAudio();
  delete buff; buff = nullptr;
  delete file; file = nullptr;
  tracks.clear();
  order.clear();
  libDirty = false;
  folderMissing = false;
  if (!sdBegin()) { Serial.println("keine Karte / Karte nicht lesbar"); return false; }
  String base = S.folder;
  File root;
  if (base.length()) {
    root = SD.open(base.c_str());
    if (!root || !root.isDirectory()) { folderMissing = true; Serial.printf("Ordner %s fehlt -> ganze Karte\n", S.folder); base = ""; }
  }
  if (!base.length()) root = SD.open("/");
  scanDir(root, base);
  root.close();
  std::sort(tracks.begin(), tracks.end(), [](const String &a, const String &b) { return a.compareTo(b) < 0; });
  Serial.printf("%u MP3-Dateien gefunden\n", (unsigned)tracks.size());
  detValid = digitalRead(P_SD_DET) == LOW;
  int i = findTrack(S.lastPath);
  if (i >= 0) cur = i; else { cur = 0; S.lastPos = 0; }
  return !tracks.empty();
}

bool startTrack(int i, uint32_t startPos = 0) {
  if (tracks.empty()) return false;
  setPhase("lied starten");
  int next = (i % (int)tracks.size() + (int)tracks.size()) % (int)tracks.size();
  if (saveDue) saveNow();            // noch das alte Lied mit seiner Position sichern (2.0.2: vorher neuer Name + alte Position)
  stopAudio();
  cur = next;
  delete buff; buff = nullptr;
  delete file;
  file = new AudioFileSourceSD(tracks[cur].c_str());
  if (startPos && startPos + 4096 < file->getSize()) file->seek(startPos, SEEK_SET);
  else startPos = 0;
  buff = new AudioFileSourceBuffer(file, READ_BUF_BYTES);
  applyAudioSettings();
  out->eq.reset();
  bool ok = mp3->begin(buff, out);
  Serial.printf("Lied %d/%u: %s%s %s\n", cur + 1, (unsigned)tracks.size(), tracks[cur].c_str(),
                startPos ? " (fortgesetzt)" : "", ok ? "" : "(Fehler)");
  strncpy(S.lastPath, tracks[cur].c_str(), sizeof(S.lastPath) - 1);
  S.lastPos = startPos;
  saveLater();
  return ok;
}

bool playFrom(int i, int dir, uint32_t startPos) {
  for (int n = 0; n < (int)tracks.size() && n < 20; n++) {
    if (cardPulled()) return false;
    if (startTrack(i, n == 0 ? startPos : 0)) return true;
    rp2040.wdt_reset();
    i = stepIndex(dir);
  }
  cardOk = mountCard();
  return cardOk && startTrack(cur);
}

// Wiedergabe (wieder) beginnen: nach Dateizugriff der App ggf. neu einlesen, an der gespeicherten Stelle weiter
bool resumePlayback() {
  if (libDirty || !cardOk) cardOk = mountCard();
  if (!cardOk) return false;
  amps(true);
  return playFrom(cur, 1, S.resume ? S.lastPos : 0);
}

void waitForCard(bool autoplay = true) {
  amps(false);
  playing = false;
  uint32_t tTry = 0, tDown = 0;
  while (!cardOk) {
    rp2040.wdt_reset();
    serviceUsb();
    uint32_t now = millis();
    led((now % 1000) < 80 || ((now % 1000) > 200 && (now % 1000) < 280));
    if (playDown()) { if (!tDown) tDown = now; if (now - tDown > OFF_MS) { powerOff(); tDown = 0; } }
    else tDown = 0;
    if (pendAct == A_OFF) { pendAct = A_NONE; powerOff(); }
    if (!usb() && S.autoOffMin && now - lastActivity > S.autoOffMin * 60000UL) powerOff();
    // SD.begin ohne Karte blockiert ca. 2 s -> mit offener App nur probieren, wenn der Kartenschalter "steckt" meldet
    if (now - tTry > (appActive() ? 5000UL : 2000UL) && (!appActive() || digitalRead(P_SD_DET) == LOW)) {
      tTry = now; setPhase("karte einlesen"); cardOk = mountCard(); tTry = millis();
    }
    delay(10);
  }
  led(false);
  if (autoplay && !appActive()) { playing = resumePlayback(); }
  else { amps(false); playing = false; Serial.println("Karte bereit -> Pause"); }
  lastActivity = millis();
}

// ---------------------------------------------------------------- Tasten
Ev poll(Btn &b, uint32_t longMs) {
  bool d = digitalRead(b.pin) == (b.activeHigh ? HIGH : LOW);
  uint32_t now = millis();
  if (d && !b.down) { b.down = true; b.t0 = now; b.longDone = false; return NONE; }
  if (d && b.down && !b.longDone && now - b.t0 > longMs) { b.longDone = true; return LONG; }
  if (!d && b.down) { b.down = false; if (!b.longDone && now - b.t0 > 30) return SHORT; }
  return NONE;
}
void swallow(Btn &b) { if (b.down) b.longDone = true; }

// + und - zusammen: kurz = Akkuansage, 3 s mit USB = Bootloader. true, solange beide gedrueckt sind.
bool bootCombo(bool allowAnnounce = true) {
  static bool wasBoth = false;
  static uint32_t tBoth = 0;
  bool both = digitalRead(P_BTN_UP) == LOW && digitalRead(P_BTN_DN) == LOW;
  if (!both) {
    if (wasBoth) {
      wasBoth = false;
      uint32_t d = millis() - tBoth;
      if (allowAnnounce && d > 40 && d < COMBO_SHORT_MAX) pendAct = A_BEEP;
    }
    comboT0 = 0;
    return false;
  }
  if (!wasBoth) { wasBoth = true; tBoth = millis(); }
  if (!comboT0) comboT0 = millis();
  if (usb() && millis() - comboT0 > 3000) {
    Serial.println("Bootloader (RPI-RP2)");
    stopAudio(); amps(false); saveNow();
    for (int i = 0; i < 10; i++) { led(i & 1); delay(50); }
    rp2040.rebootToBootloader();
  }
  return true;
}

// ---------------------------------------------------------------- Aus
// Regler loslassen. Ohne USB ist das Geraet danach stromlos. Mit USB laeuft der RP2040 weiter (Laden, App, Update)
// und wartet, bis Play gedrueckt, die App "Ein" sendet oder USB abgezogen wird.
void powerOff(bool beep) {
  Serial.println("aus");
  bool wasPlaying = mp3 && mp3->isRunning();
  if (wasPlaying) S.lastPos = curPos();
  stopAudio();
  playing = false;
  if (beep) beepOff();                                    // nicht beim blossen Anstecken ans Ladegeraet
  amps(false);
  saveNow();
  blink(3, 120);
  while (playDown()) { delay(10); rp2040.wdt_reset(); }
  digitalWrite(P_HOLD, LOW);
  isOff = true;
  delay(300);
  uint32_t t0 = 0, idleT0 = millis();
  pendAct = A_NONE;
  while (true) {                                          // nur mit USB-Strom sind wir hier noch
    rp2040.wdt_reset();
    serviceUsb();
    led((millis() / 1000) % 2);
    bool anyBtn = playDown() || digitalRead(P_BTN_UP) == LOW || digitalRead(P_BTN_DN) == LOW;
    bootCombo(false);
    if (playDown()) { if (!t0) t0 = millis(); if (millis() - t0 > ON_HOLD_MS) break; }
    else t0 = 0;
    int a = pendAct;
    if (a == A_ON || a == A_PLAY || a == A_TOGGLE) { pendAct = A_NONE; break; }
    if (a != A_NONE) pendAct = A_NONE;                    // andere Befehle sind im Aus-Zustand ohne Wirkung
    if (saveDue && (int32_t)(millis() - saveDue) > 0) saveNow();
    if (anyBtn || tud_mounted()) idleT0 = millis();
    else if (millis() - idleT0 > SLEEP_AFTER_MS) sleepUntilButton();
    delay(20);
  }
  digitalWrite(P_HOLD, HIGH);
  isOff = false;
  S.powerOns++;
  if (S.volStart) S.vol = am::clampi(S.volStart, 1, S.volMax);
  applyAudioSettings();
  Serial.println("ein (USB)");
  while (playDown()) { delay(10); rp2040.wdt_reset(); }
  led(false);
  beepOn();
  lastActivity = millis();
}

// ---------------------------------------------------------------- USB: Plattform fuer amlib
struct UsbIo : am::Io {
  int readSome(uint8_t *b, int n) override {
    CoreMutex m(&USB.mutex, false);
    if (!m) return 0;
    tud_task();
    uint32_t a = tud_cdc_available();
    if (!a) return 0;
    return (int)tud_cdc_read(b, a < (uint32_t)n ? a : (uint32_t)n);
  }
  void write(const uint8_t *b, int n) override { Serial.write(b, n); }
  void flush() override { Serial.flush(); }
  uint32_t ms() override { return millis(); }
  void idle() override { rp2040.wdt_reset(); led((millis() / 80) % 2); }
};

struct SdFsys : am::Fsys {
  File dir, wf, rf;
  bool ready() override {
    if (cardPulled()) return false;
    if (!sdMounted) sdBegin();
    return sdMounted;
  }
  bool exists(const char *p) override { return SD.exists(p); }
  bool isDir(const char *p) override { File f = SD.open(p); bool d = f && f.isDirectory(); if (f) f.close(); return d; }
  bool mkdir(const char *p) override { return SD.mkdir(p); }
  bool remove(const char *p) override { return SD.remove(p); }
  bool rmdir(const char *p) override { return SD.rmdir(p); }
  bool rename(const char *a, const char *b) override { return SD.rename(a, b); }
  bool listBegin(const char *p) override { dir = SD.open(p); return dir && dir.isDirectory(); }
  bool listNext(am::DirEnt &e) override {
    File f = dir.openNextFile();
    if (!f) return false;
    strncpy(e.name, f.name(), sizeof(e.name) - 1); e.name[sizeof(e.name) - 1] = 0;
    e.dir = f.isDirectory(); e.size = e.dir ? 0 : (uint32_t)f.size();
    f.close();
    return true;
  }
  void listEnd() override { if (dir) dir.close(); }
  bool wopen(const char *p) override { wf = SD.open(p, FILE_WRITE); return (bool)wf; }
  int wwrite(const uint8_t *b, int n) override { return (int)wf.write(b, n); }
  bool wclose() override { if (!wf) return false; wf.flush(); wf.close(); return true; }
  bool ropen(const char *p, uint32_t &size) override { rf = SD.open(p, FILE_READ); if (!rf) return false; size = rf.size(); return true; }
  int rread(uint8_t *b, int n) override { return rf.read(b, n); }
  void rclose() override { if (rf) rf.close(); }
  bool space(uint64_t &total, uint64_t &freeB, int &fat, bool countFree) override {
    fat = SD.fatType();
    total = (uint64_t)SD.clusterSize() * (uint64_t)SD.totalClusters();
    freeB = 0;
    if (!countFree) return total > 0;
    // Freie Cluster zaehlen liest die ganze FAT (bei 32 GB einige Sekunden) -> Watchdog solange aus
    hw_clear_bits(&watchdog_hw->ctrl, WATCHDOG_CTRL_ENABLE_BITS);
    FSInfo fi; bool ok = SDFS.info(fi);
    rp2040.wdt_begin(8000);
    if (!ok) return false;
    total = fi.totalBytes; freeB = fi.totalBytes - fi.usedBytes;
    return true;
  }
};

struct PlayerHost : am::Host {
  void statusFields(am::Json &j) override {
    float v = vbat();
    bool u = usb();
    const char *chg = !u ? "" : (v >= 4.12f ? "voll" : "laedt");
    j.kb("on", !isOff).kb("play", playing).kf("vbat", v, 2).k("pct", (long)am::batteryPercent(v)).kb("usb", u).k("chg", chg)
     .kf("temp", analogReadTemp(), 1).kb("card", cardOk || sdMounted).k("tracks", (long)tracks.size())
     .k("cur", (long)cur).k("path", (cur >= 0 && cur < (int)tracks.size()) ? tracks[cur].c_str() : "")
     .ku("pos", curPos()).ku("size", file && mp3 && mp3->isRunning() ? file->getSize() : 0)
     .k("vol", (long)S.vol).k("volMax", (long)S.volMax).kb("lowBat", lowBat).kb("dirty", libDirty)
     .kb("folderMissing", folderMissing).ku("up", (millis() - bootMs) / 1000).k("rate", (long)(out ? out->rate() : 0))
     .k("rst", resetReason).ku("lag", lagMax).k("lagAt", lagPhase).ku("heap", rp2040.getFreeHeap());
    lagMax = 0; lagPhase = "";
  }
  void cardTakeover() override {
    if (mp3 && mp3->isRunning()) {
      S.lastPos = curPos();
      stopAudio();
      Serial.println("App greift auf die Karte zu -> Musik angehalten");
    }
    delete buff; buff = nullptr;
    delete file; file = nullptr;
    if (playing) { playing = false; }
    if (ampsOn) amps(false);
  }
  bool isPlaying() override { return playing; }
  void filesChanged() override { libDirty = true; }
  int trackCount() override { return (int)tracks.size(); }
  const char *track(int i) override { return tracks[i].c_str(); }
  bool action(const char *verb, int arg, const char *&err) override {
    struct { const char *v; int a; } map[] = {{"play", A_PLAY}, {"pause", A_PAUSE}, {"toggle", A_TOGGLE}, {"next", A_NEXT},
                                              {"prev", A_PREV}, {"track", A_TRACK}, {"off", A_OFF}, {"on", A_ON}, {"beep", A_BEEP}};
    if (!strcmp(verb, "vol")) {
      if (arg < 1 || arg > S.volMax) { err = "Lautstärke außerhalb 1..Grenze"; return false; }
      S.vol = arg; applyAudioSettings(); saveLater(); return true;
    }
    for (auto &m : map) {
      if (strcmp(verb, m.v)) continue;
      if (isOff && !(m.a == A_ON || m.a == A_PLAY || m.a == A_TOGGLE)) { err = "Gerät ist aus"; return false; }
      if (m.a == A_TRACK && (arg < 0 || arg >= (int)tracks.size())) { err = "kein solches Lied"; return false; }
      pendArg = arg; pendAct = m.a; return true;
    }
    return false;
  }
  int rescan() override { cardOk = mountCard(); return (int)tracks.size(); }
  am::Settings &settings() override { return S; }
  void settingsChanged() override {
    am::sanitize(S);
    applyAudioSettings();
    saveLater();
  }
  void bootloader() override {
    stopAudio(); amps(false); saveNow();
    delay(100);
    rp2040.rebootToBootloader();
  }
  void reboot() override { stopAudio(); amps(false); saveNow(); delay(100); watchdog_reboot(0, 0, 10); while (1) {} }
  const char *chipId() override { return rp2040.getChipID(); }
};

UsbIo usbIo;
SdFsys sdFs;
PlayerHost host;
am::Proto proto(usbIo, sdFs, host);

void serviceUsb() {
  uint32_t now = millis();
  if (lastSvc && now - lastSvc > lagMax) { lagMax = now - lastSvc; lagPhase = phase; }
  lastSvc = now;
  phase = playing ? "musik" : (isOff ? "aus" : "pause");
  bool dtr = tud_cdc_connected();
  if (dtr && !wasDtr)
    Serial.printf("OS %s: Start durch %s, seit %lu s, %s, Karte %s, %u Lieder\n", AM_FW_VERSION, resetReason,
                  (unsigned long)((now - bootMs) / 1000), isOff ? "aus" : (playing ? "spielt" : "Pause"), cardOk ? "ok" : "fehlt", (unsigned)tracks.size());
  wasDtr = dtr;
  uint32_t before = proto.lastRx;
  proto.poll();
  if (proto.lastRx != before) { lastCmd = millis(); if (!lastCmd) lastCmd = 1; lastActivity = millis(); }
  lastSvc = millis();
}

// ---------------------------------------------------------------- Start
void setup() {
  pinMode(P_HOLD, OUTPUT); digitalWrite(P_HOLD, HIGH);      // als Erstes: Regler festhalten
  pinMode(P_AMP_EN, OUTPUT); amps(false);
  pinMode(P_LED, OUTPUT); led(true);
  pinMode(P_BTN_PLAY, INPUT);
  pinMode(P_BTN_UP, INPUT_PULLUP); pinMode(P_BTN_DN, INPUT_PULLUP);
  pinMode(P_VBUS, INPUT); pinMode(P_SD_DET, INPUT);
  analogReadResolution(12);
  Serial.begin(115200);
  bootMs = millis();
  for (int i = 0; i < 64; i++) sineTab[i] = (int16_t)(32767.0f * sinf(i * 6.2831853f / 64.0f));

  bool wakeReboot = watchdog_hw->scratch[0] == WAKE_MAGIC;
  watchdog_hw->scratch[0] = 0;
  RP2040::resetReason_t rr = rp2040.getResetReason();
  bool wdtRestart = !wakeReboot && rr == RP2040::WDT_RESET;
  resetReason = wakeReboot ? "Aufwachen" : rr == RP2040::WDT_RESET ? "WATCHDOG (Haenger!)" : rr == RP2040::PWRON_RESET ? "Strom an"
              : rr == RP2040::RUN_PIN_RESET ? "RUN-Pin" : rr == RP2040::SOFT_RESET ? "Software" : rr == RP2040::DEBUG_RESET ? "Debug" : "unbekannt";
  uint32_t t0 = millis();
  while (!wdtRestart && playDown() && millis() - t0 < ON_HOLD_MS) delay(10);
  bool held = wdtRestart || millis() - t0 >= ON_HOLD_MS;
  rp2040.wdt_begin(8000);

  EEPROM.begin(1024);
  EEPROM.get(0, S);
  if (S.magic != am::SET_MAGIC) {
    uint32_t m; int32_t oldTrack, oldVol;
    EEPROM.get(0, m); EEPROM.get(4, oldTrack); EEPROM.get(8, oldVol);
    am::defaults(S);
    if (m == OLD_MAGIC_C6) S.vol = am::clampi(oldVol, 1, am::VOL_STEPS);   // Lautstaerke aus C6 uebernehmen
    Serial.println("Einstellungen neu angelegt");
  }
  am::sanitize(S);
  if (S.volStart) S.vol = am::clampi(S.volStart, 1, S.volMax);

  SPI1.setRX(P_SD_MISO); SPI1.setSCK(P_SD_SCK); SPI1.setTX(P_SD_MOSI);
  out = new AudioOut();
  out->SetGain(0.99f);
  applyAudioSettings();
  out->SetPinout(P_I2S_BCLK, P_I2S_LRCK, P_I2S_DATA);
  mp3 = new AudioGeneratorMP3();

  if (usb() && !held) powerOff(false);                     // nur USB: Geraet bleibt "aus", laedt, App hat Zugriff
  else if (!held) { led(false); digitalWrite(P_HOLD, LOW); delay(1000); powerOff(false); }
  else { S.powerOns++; if (!wdtRestart) beepOn(); }
  while (playDown()) { delay(10); rp2040.wdt_reset(); }
  Serial.printf("AlpenMesh Light 2 OS %s ein, Akku %.2f V, USB %d%s\n", AM_FW_VERSION, vbat(), usb(), wdtRestart ? ", nach Watchdog" : "");

  lastActivity = millis();
  cardOk = mountCard();
  if (!cardOk) waitForCard();
  else if (appActive()) { playing = false; Serial.println("App verbunden -> Pause"); }
  else { amps(true); playing = playFrom(cur, 1, S.resume ? S.lastPos : 0); }
  lastActivity = millis();
  led(false);
}

// nach dem Wiedereinschalten (nur am USB moeglich): mit App -> Pause, sonst weiterspielen
void afterPowerOn() {
  if (!(cardOk || (cardOk = mountCard()))) { waitForCard(); return; }
  if (appActive()) { playing = false; amps(false); Serial.println("App verbunden -> Pause"); }
  else playing = resumePlayback();
}

void doToggle(bool wantPlay) {
  if (wantPlay == playing) return;
  playing = wantPlay;
  if (playing) {
    if (!mp3->isRunning()) playing = resumePlayback();
    else amps(true);
  } else {
    amps(false);                                          // Pause: Verstaerker aus
    S.lastPos = curPos();
    saveLater();
  }
  Serial.println(playing ? "Play" : "Pause");
  lastActivity = millis();
}

void skip(int dir) {
  if (libDirty || !cardOk) { cardOk = mountCard(); if (!cardOk) return; }
  amps(true);
  playing = playFrom(stepIndex(dir), dir);
  lastActivity = millis();
}

void volStep(int d) {
  int v = am::clampi(S.vol + d, 1, S.volMax);
  if (v == S.vol) beepLimit();
  S.vol = v; out->setVolume(gainFor(S.vol)); saveLater();
  lastActivity = millis();
}

void loop() {
  rp2040.wdt_reset();
  serviceUsb();
  uint32_t now = millis();

  if (cardOk && cardPulled()) {
    Serial.println("Karte gezogen -> Stopp");
    stopAudio(); playing = false; cardOk = false; sdMounted = false;
    beepCard(); amps(false);
    waitForCard(false);
    return;
  }

  if (playing) {
    if (!mp3->isRunning() || !mp3->loop()) {
      stopAudio();
      playing = playFrom(stepIndex(1));
      if (!playing) { stopAudio(); amps(false); cardOk = false; waitForCard(false); return; }
    }
    lastActivity = now;
  }

  // Befehle aus der App (oder Akkuansage von den Tasten)
  int a = pendAct;
  if (a != A_NONE) {
    pendAct = A_NONE;
    switch (a) {
      case A_PLAY: doToggle(true); break;
      case A_PAUSE: doToggle(false); break;
      case A_TOGGLE: doToggle(!playing); break;
      case A_NEXT: skip(1); break;
      case A_PREV: skip(-1); break;
      case A_TRACK:
        if (libDirty || !cardOk) cardOk = mountCard();
        if (cardOk && pendArg < (int)tracks.size()) { amps(true); playing = playFrom(pendArg); }
        lastActivity = now; break;
      case A_OFF: powerOff(); afterPowerOn(); return;
      case A_BEEP: batteryAnnounce(); break;
      default: break;
    }
  }

  if (bootCombo()) { swallow(bUp); swallow(bDn); poll(bUp, LONG_MS); poll(bDn, LONG_MS); return; }

  Ev e = poll(bPlay, OFF_MS);
  if (e == SHORT) doToggle(!playing);
  else if (e == LONG) {
    powerOff();                                           // kommt nur mit USB zurueck
    afterPowerOn();
    return;
  }
  e = poll(bUp, LONG_MS);
  if (e == SHORT) volStep(+1);
  else if (e == LONG) skip(1);
  e = poll(bDn, LONG_MS);
  if (e == SHORT) volStep(-1);
  else if (e == LONG) skip(-1);

  if (saveDue && !playing && (int32_t)(now - saveDue) > 0) saveNow();

  // Akku, Statistik, Selbstabschaltung (jede Sekunde)
  static uint32_t tChk = 0;
  if (now - tChk > 1000) {
    tChk = now;
    if (playing) S.playSec++;
    float v = vbat();
    bool valid = v > 2.5f && v < 4.6f;
    lowCount = (valid && !usb() && v < VBAT_OFF) ? lowCount + 1 : 0;
    if (lowCount >= 3) {
      Serial.printf("Akku leer (%.2f V)\n", v); lowCount = 0;
      powerOff();
      afterPowerOn();
      return;
    }
    if (!usb() && !playing && S.autoOffMin && now - lastActivity > S.autoOffMin * 60000UL) {
      Serial.println("Selbstabschaltung");
      powerOff();
      afterPowerOn();
      return;
    }
    bool nowLow = valid && !usb() && v < VBAT_LOW;
    if (nowLow && (!lowBat || now - lowBeepAt > LOWBAT_REPEAT_MS)) { beepLow(); lowBeepAt = now; }
    lowBat = nowLow;
  }
  if (lowBat) led((now % 250) < 60);
  else if (playing) led(S.ledPlay && (now % 3000) < 40);
  else led(true);
}
