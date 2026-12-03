// Geraete-Simulator: derselbe amlib.h-Code wie auf dem RP2040, mit POSIX-Dateisystem als "microSD"
// und einem Pseudo-Terminal als "USB". Druckt den Pfad des seriellen Ports.
//   ./simdev <kartenordner> [--slow]
#include "../firmware/AlpenMeshLight2_OS/amlib.h"
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <termios.h>
#include <time.h>
#include <errno.h>
#include <string>
#include <vector>
#include <algorithm>

static std::string root;
static int mfd;
static bool lagMode = false;
static int statusCalls = 0;
static uint32_t nowMs() { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (uint32_t)(t.tv_sec * 1000 + t.tv_nsec / 1000000); }
static std::string P(const char *p) { return root + p; }

struct PtyIo : am::Io {
  int readSome(uint8_t *b, int n) override { int r = read(mfd, b, n); return r > 0 ? r : 0; }
  void write(const uint8_t *b, int n) override {
    while (n > 0) { int w = ::write(mfd, b, n); if (w > 0) { b += w; n -= w; } else usleep(200); }
  }
  void flush() override {}
  uint32_t ms() override { return nowMs(); }
  void idle() override { usleep(100); }
};

struct PosixFs : am::Fsys {
  DIR *d = nullptr; std::string dpath; FILE *wf = nullptr, *rf = nullptr;
  bool ready() override { struct stat s; return stat(root.c_str(), &s) == 0; }
  bool exists(const char *p) override { struct stat s; return stat(P(p).c_str(), &s) == 0; }
  bool isDir(const char *p) override { struct stat s; return stat(P(p).c_str(), &s) == 0 && S_ISDIR(s.st_mode); }
  bool mkdir(const char *p) override { return ::mkdir(P(p).c_str(), 0755) == 0; }
  bool remove(const char *p) override { return ::unlink(P(p).c_str()) == 0; }
  bool rmdir(const char *p) override { return ::rmdir(P(p).c_str()) == 0; }
  bool rename(const char *a, const char *b) override { return ::rename(P(a).c_str(), P(b).c_str()) == 0; }
  bool listBegin(const char *p) override { dpath = P(p); d = opendir(dpath.c_str()); return d != nullptr; }
  bool listNext(am::DirEnt &e) override {
    for (;;) {
      dirent *x = readdir(d); if (!x) return false;
      if (!strcmp(x->d_name, ".") || !strcmp(x->d_name, "..")) continue;
      strncpy(e.name, x->d_name, sizeof e.name - 1); e.name[sizeof e.name - 1] = 0;
      struct stat s; stat((dpath + "/" + x->d_name).c_str(), &s);
      e.dir = S_ISDIR(s.st_mode); e.size = e.dir ? 0 : (uint32_t)s.st_size; return true;
    }
  }
  void listEnd() override { if (d) closedir(d); d = nullptr; }
  bool wopen(const char *p) override { wf = fopen(P(p).c_str(), "ab"); return wf != nullptr; }
  int wwrite(const uint8_t *b, int n) override { return (int)fwrite(b, 1, n, wf); }
  bool wclose() override { if (!wf) return false; fclose(wf); wf = nullptr; return true; }
  bool ropen(const char *p, uint32_t &size) override {
    rf = fopen(P(p).c_str(), "rb"); if (!rf) return false;
    struct stat s; fstat(fileno(rf), &s); size = (uint32_t)s.st_size; return true;
  }
  int rread(uint8_t *b, int n) override { return (int)fread(b, 1, n, rf); }
  void rclose() override { if (rf) fclose(rf); rf = nullptr; }
  bool space(uint64_t &t, uint64_t &f, int &fat, bool countFree) override {
    struct statvfs v; statvfs(root.c_str(), &v);
    t = (uint64_t)v.f_blocks * v.f_frsize; f = countFree ? (uint64_t)v.f_bavail * v.f_frsize : 0; fat = 32; return true;
  }
};

struct SimHost : am::Host {
  am::Settings s; std::vector<std::string> tracks; bool playing = false, off = false; int cur = 0; int takeovers = 0;
  SimHost() { am::defaults(s); }
  void scan(const std::string &rel) {
    DIR *d = opendir(P(rel.empty() ? "/" : rel.c_str()).c_str()); if (!d) return;
    while (dirent *x = readdir(d)) {
      if (x->d_name[0] == '.') continue;
      std::string full = rel + "/" + x->d_name; struct stat st; stat(P(full.c_str()).c_str(), &st);
      if (S_ISDIR(st.st_mode)) scan(full);
      else { std::string l = x->d_name; std::transform(l.begin(), l.end(), l.begin(), ::tolower); if (l.size() > 4 && l.substr(l.size() - 4) == ".mp3") tracks.push_back(full); }
    }
    closedir(d);
  }
  int rescan() override { tracks.clear(); scan(s.folder); std::sort(tracks.begin(), tracks.end()); return (int)tracks.size(); }
  void statusFields(am::Json &j) override {
    if (lagMode && ++statusCalls % 4 == 0) { fprintf(stderr, "[sim] blockiere 5 s\n"); usleep(5000000); }
    j.kb("on", !off).kb("play", playing).kf("vbat", 3.93f, 2).k("pct", (long)am::batteryPercent(3.93f)).kb("usb", true).k("chg", "laedt")
     .kf("temp", 23.4f, 1).kb("card", true).k("tracks", (long)tracks.size()).k("cur", (long)cur)
     .k("path", cur < (int)tracks.size() ? tracks[cur].c_str() : "").ku("pos", playing ? 123456 : 0).ku("size", playing ? 4000000 : 0)
     .k("vol", (long)s.vol).k("volMax", (long)s.volMax).kb("lowBat", false).kb("dirty", false).kb("folderMissing", false)
     .ku("up", nowMs() / 1000).k("rate", 44100L);
  }
  void cardTakeover() override { if (playing) fprintf(stderr, "[sim] takeover -> pause\n"); playing = false; takeovers++; }
  bool isPlaying() override { return playing; }
  void filesChanged() override {}
  int trackCount() override { return (int)tracks.size(); }
  const char *track(int i) override { return tracks[i].c_str(); }
  bool action(const char *v, int arg, const char *&err) override {
    fprintf(stderr, "[sim] action %s %d\n", v, arg);
    if (!strcmp(v, "vol")) { if (arg < 1 || arg > s.volMax) { err = "Lautstaerke ausserhalb 1..Grenze"; return false; } s.vol = arg; return true; }
    if (!strcmp(v, "play")) { playing = true; off = false; return true; }
    if (!strcmp(v, "pause")) { playing = false; return true; }
    if (!strcmp(v, "toggle")) { playing = !playing; off = false; return true; }
    if (!strcmp(v, "next")) { if (!tracks.empty()) cur = (cur + 1) % tracks.size(); playing = true; return true; }
    if (!strcmp(v, "prev")) { if (!tracks.empty()) cur = (cur + tracks.size() - 1) % tracks.size(); playing = true; return true; }
    if (!strcmp(v, "track")) { if (arg < 0 || arg >= (int)tracks.size()) { err = "kein solches Lied"; return false; } cur = arg; playing = true; return true; }
    if (!strcmp(v, "off")) { off = true; playing = false; return true; }
    if (!strcmp(v, "on")) { off = false; return true; }
    if (!strcmp(v, "beep")) return true;
    return false;
  }
  am::Settings &settings() override { return s; }
  void settingsChanged() override { am::sanitize(s); }
  void bootloader() override { fprintf(stderr, "[sim] BOOTSEL\n"); }
  void reboot() override { fprintf(stderr, "[sim] REBOOT\n"); }
  const char *chipId() override { return "E6614103E7SIM001"; }
};

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "usage: simdev <dir>\n"); return 1; }
  root = argv[1];
  lagMode = argc > 2 && !strcmp(argv[2], "--lag");
  mfd = posix_openpt(O_RDWR | O_NOCTTY);
  grantpt(mfd); unlockpt(mfd);
  termios t; int sfd = open(ptsname(mfd), O_RDWR | O_NOCTTY); tcgetattr(sfd, &t); cfmakeraw(&t); tcsetattr(sfd, TCSANOW, &t);
  fcntl(mfd, F_SETFL, fcntl(mfd, F_GETFL) | O_NONBLOCK);
  printf("%s\n", ptsname(mfd)); fflush(stdout);
  PtyIo io; PosixFs fs; SimHost host; host.rescan();
  am::Proto proto(io, fs, host);
  const char *hello = "Simulator gestartet (Debugzeile)\n"; io.write((const uint8_t *)hello, strlen(hello));
  for (;;) { proto.poll(); usleep(500); }
}
