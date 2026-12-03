#include "../firmware/AlpenMeshLight2_OS/amlib.h"
#include <math.h>
// misst die Verstaerkung des Filters je Frequenz (Sinus, eingeschwungen), fs = 44100
double gainAt(int bass, int treble, double f, int bal = 0, int ch = 0, double amp = 0.25) {
  am::Eq e; e.set(bass, treble, bal, false);
  const int fs = 44100, N = fs; double inP = 0, outP = 0;
  for (int i = 0; i < N + fs / 2; i++) {
    int32_t x = (int32_t)(amp * 32767 * sin(2 * M_PI * f * i / fs)), l = x, r = x;
    e.process(l, r);
    int32_t y = ch ? r : l;
    if (i >= fs / 2) { inP += (double)x * x; outP += (double)y * y; }
  }
  return 10 * log10(outP / inP);
}
int main() {
  double fr[] = {50, 100, 200, 340, 500, 1000, 2000, 4000, 8000, 12000, 16000};
  int cases[][2] = {{0, 0}, {9, 0}, {-6, 0}, {0, 6}, {0, -6}, {6, 6}};
  printf("Bass/Hoehen  "); for (double f : fr) printf("%7.0f", f); printf("  Hz\n");
  for (auto &c : cases) {
    printf("%+3d/%+3d dB  ", c[0], c[1]);
    for (double f : fr) printf("%7.1f", gainAt(c[0], c[1], f));
    printf("\n");
  }
  printf("Balance +6: links %.1f dB, rechts %.1f dB (1 kHz)\n", gainAt(0, 0, 1000, 6, 0), gainAt(0, 0, 1000, 6, 1));
  // Vollaussteuerung, extremste Einstellung, Rechteck (schlimmster Fall) -> darf nach sat16 nicht umklappen
  am::Eq e; e.set(9, 6, -10, false); int32_t mx = 0; bool wrap = false; int16_t prev = 0;
  for (int i = 0; i < 200000; i++) {
    int32_t x = ((i / 40) & 1) ? 32767 : -32768, l = x, r = x; e.process(l, r);
    int16_t s = am::sat16(r); if (abs(l) > mx) mx = abs(l); if (abs(r) > mx) mx = abs(r);
    if (i > 100 && ((prev > 30000 && s < -30000) && x > 0)) wrap = true; prev = s;
  }
  printf("Extremfall Rechteck voll: max |y| = %d (int32, kein Ueberlauf: %s)\n", mx, mx < 2000000000 ? "ja" : "NEIN");
  printf("Mono: "); { am::Eq m; m.set(0,0,0,true); int32_t l = 10000, r = -10000; m.process(l, r); printf("L=%d R=%d (erwartet 0/0)\n", l, r); }
  printf("Akku %%: 4.20->%d 3.90->%d 3.75->%d 3.40->%d 3.20->%d ; Toene 100%%->%d 60%%->%d 30%%->%d 5%%->%d\n",
    am::batteryPercent(4.2f), am::batteryPercent(3.9f), am::batteryPercent(3.75f), am::batteryPercent(3.4f), am::batteryPercent(3.2f),
    am::batteryBeeps(100), am::batteryBeeps(60), am::batteryBeeps(30), am::batteryBeeps(5));
  printf("dbToLin(9)=%.5f (pow: %.5f)  dbToLin(-10)=%.5f (pow: %.5f)\n", am::dbToLin(9), pow(10, 9 / 20.0), am::dbToLin(-10), pow(10, -0.5));
  // CRC gegen zlib-Referenzwert "123456789" = CBF43926
  printf("crc32(123456789) = %08x (soll cbf43926)\n", am::crc32(0, (const uint8_t*)"123456789", 9));
}
