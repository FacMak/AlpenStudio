# PoC 1 – Portable Bibliothek, SQLite & Rechnerwechsel – FINDINGS

**Stand:** 25.11.2026 · **Ordner:** `poc/01_library/` (Testdaten/Ergebnisse: `poc/sample_data/01_library/results/`, nicht im Git)

**Gesamtstatus: TEILWEISE.** Alle Software-Kriterien sind bestanden. Es fehlen ein **physisches USB-Abziehen** und ein Test auf einer **echten externen SSD (exFAT) bzw. macOS**, weil keine Hardware vorhanden war.

*(Bericht vom Sub-Agenten erstellt; vom Haupt-Agenten gespeichert, da der Sub-Agent keine Berichtsdateien anlegen durfte.)*

## 1. System- & Tool-Stand
- Windows 11 Pro Insider 10.0.26340 · Ryzen 9 5900X (12C/24T) · 31,9 GB RAM
- Datenträger (alle intern, NTFS): C: 970 PRO NVMe, D: Kingston A400 SATA, E: 860 EVO SATA, F: SN850X NVMe. **Kein externer/USB-Datenträger.**
- Node v24.21.0: `node:sqlite` mit SQLite 3.53.4, ohne ExperimentalWarning. In der Doku noch nicht als „Stable“ geführt.
- better-sqlite3 13.2.0 (SQLite 3.54.1): N-API mit mitgelieferten Prebuilds für win/mac/linux × x64/arm64.
- Electron 45.5.0 (Node 24.22.3, ABI 150): **`node:sqlite` funktioniert, better-sqlite3 13 funktioniert ohne Rebuild** (getestet über ELECTRON_RUN_AS_NODE).
- TypeScript 7.0.2 nur als Typecheck. Ausgeführt wird über das native Type-Stripping von Node 24.
- Testdateien: synthetische „Kartendateien“ `GX01xxxx.MP4` (Zufallsbytes, 32 KB bis 1 MB). Für diesen PoC reicht das, weil nur Bytes kopiert und gehasht werden.

## 2. Bibliotheksformat
```
<beliebiger Ort>/Telemyra.library/
  library.json          format, formatVersion, libraryId (UUIDv7), journalMode, lastPrepared{at,hostname,report,ok,dbSha256,dbSize,verifiedAt,verifyResult}
  db/library.sqlite     eine SQLite-Datei
  db/backups/           Snapshots über die SQLite-Backup-API (3 rollierend)
  originals/YYYY-MM-DD/ Copy-first-Originale, nach dem Import schreibgeschützt
  projects/<id>/  assets/  quarantine/<ts>/  reports/  lock/library.lock
```
- IDs: UUIDv7 nach RFC 9562, monoton innerhalb eines Prozesses (200k getestet).
- Referenzen: nur relative POSIX-Pfade. Abgelehnt: absolute Pfade, Laufwerksbuchstaben, `\`, `..`, reservierte Windows-Namen, Punkt/Leerzeichen am Segmentende, Nicht-NFC-Unicode. Doppelte Kartennamen erhalten den Suffix `__<8hex>`.
- 0 Treffer bei der Suche nach Basispfad bzw. subst-Buchstaben in den DB-Bytes und in library.json.
- Caches: `%LOCALAPPDATA%\Telemyra\cache\<libraryId>\{proxies,thumbs,waveforms,telemetry,tiles,tmp}` (macOS `~/Library/Caches/Telemyra/<id>`, Linux XDG).

## 3. SQLite
Benchmark (F: NVMe, Median aus 3 Läufen; Commit = 1-Zeilen-Transaktion; Bulk = 100k Zeilen in 1 Transaktion; Point = PK-Abfrage; Range = Zeitfenster 1 h mit ca. 120 Zeilen):

| Treiber | Journal | sync | Commits/s | ms/Commit | Bulk/s | Point q/s | Range q/s |
|---|---|---|---|---|---|---|---|
| node:sqlite | DELETE | FULL | 680 | 1,47 | 243k | 36,8k | 13,9k |
| node:sqlite | DELETE+EXCLUSIVE | FULL | 857 | 1,17 | 247k | 99,7k | 19,5k |
| node:sqlite | TRUNCATE+EXCLUSIVE | FULL | 833 | 1,20 | 252k | 103k | 18,7k |
| node:sqlite | WAL | FULL | 3106 | 0,32 | 176k | 87,2k | 19,3k |
| node:sqlite | WAL | NORMAL | 25334 | 0,04 | 175k | 85,6k | 19,2k |
| better-sqlite3 | DELETE | FULL | 680 | 1,47 | 200k | 39,7k | 17,6k |
| better-sqlite3 | DELETE+EXCLUSIVE | FULL | 853 | 1,17 | 195k | 126k | 25,5k |
| better-sqlite3 | WAL | FULL | 2928 | 0,34 | 160k | 103k | 24,6k |

- node:sqlite beim Bulk-Insert ca. 20 % schneller, better-sqlite3 beim Lesen 15–30 %. Beides weit über Bedarf.
- EXCLUSIVE macht Punktabfragen im Rollback-Modus 2,7× schneller (WAL-Niveau) → Standard für Schreib-Sitzungen.
- Auf USB-HDD sind 10–50 ms pro Commit zu erwarten (nicht gemessen) → Telemetrie-Massendaten bündeln.

| Szenario | DELETE/TRUNCATE | WAL |
|---|---|---|
| Harter Kill (75/75 Läufe) | 0 Korruption, 0 Verlust | 0 Korruption, 0 Verlust |
| Explorer-Kopie der DB während Schreiben (20 Snapshots) | 7–12/20 Kopien korrupt, immer erkannt | 0 korrupt, aber still ca. 4 % bestätigter Daten fehlen |
| Nach sauberem Schließen | eine Datei | eine Datei nur bei erfolgreichem Checkpoint |
| Netzlaufwerk / exFAT | unkritisch | -shm/mmap: nicht unterstützt bzw. riskant |
| Read-only bei Hot-Journal | schlug fehl → behoben über lokal zurückgerollten Snapshot (10/10) | gleiche Grenzen |

**Empfehlung:** DELETE + synchronous=FULL + locking_mode=EXCLUSIVE + foreign_keys + STRICT-Tabellen für die portable DB; WAL nur für die lokale Cache-DB. Treiber `node:sqlite` hinter `db.ts`, better-sqlite3 13 als Fallback.

## 4. Lock, Crash, Recovery
**Lock:** JSON mit lockId, libraryId, hostname, pid, platform, appVersion, acquiredAt, heartbeatAt. Erwerb atomar (`O_CREAT|O_EXCL`), Heartbeat 15 s (temp+fsync+rename). Stale: gleicher Host → PID tot oder Heartbeat > 120 s; fremder Host → Heartbeat > 120 s. Übernahme benennt alten Lock beiseite. Lebender fremder Host → read-only. `release()` löscht nie einen fremden Lock.

**Crash-Simulation:** Copy-first-Importe (Intent → .partial → fsync → rename → Commit) + Widget-Transaktionen mit Invariante; Kill nach 150–1500 ms (SIGKILL/taskkill /F).

| Variante | Modus | Läufe | OK | Korruption | Invariante verletzt | Verlust |
|---|---|---|---|---|---|---|
| ohne EXCL | DELETE | 25 | 25 | 0 | 0 | 0 |
| ohne EXCL | TRUNCATE | 25 | 25 | 0 | 0 | 0 |
| ohne EXCL | WAL | 25 | 25 | 0 | 0 | 0 |
| EXCL | DELETE | 25 | 25 | 0 | 0 | 0 |
| EXCL | TRUNCATE | 25 | 25 | 0 | 0 | 0 |
| EXCL | WAL | 25 | 25 | 0 | 0 | 0 |

**Schadensbilder:** 0-Byte-DB und um 100 Byte gekürzte DB wurden von `integrity_check` als „ok“ gemeldet → jetzt durch Größen-/`user_version`-/page_size-Prüfung erkannt. 16 geänderte Payload-Bytes erkennt SQLite nicht → Transfer-Prüfsumme (SHA-256 der DB in library.json) beim ersten Öffnen nach „Vorbereiten“. `restoreFromBackup` verschiebt beschädigte DB nach `db/damaged-<ts>/`.

**Recovery-Ablauf:** integrity+FK-Check → Importe `importing` zurückrollen → `*.partial` löschen → nicht referenzierte Dateien in `quarantine/` (nie löschen) → fehlende Dateien als offline melden → Render-Jobs `interrupted` → Audit-Log `library_event`.

## 5. Laufwerksbuchstabe & „Vorbereiten“
- `subst T:` → gleiche ID, 8/8 Hashes ok, kein Relink; Kopie auf C: 9/9 ok; zurück am Originalpfad 9/9 ok.
- `prepareForOtherMachine`: Schreib-Sitzung/Lock, kein laufender Job → integrity/FK → Dateiprüfung (size/SHA-256) → Cache muss außerhalb liegen → Backup → Checkpoint/DELETE, close, fsync → Bericht `reports/prepare-<ts>.json` + `dbSha256` → Lock frei → `safeToEject`.
- SHA-256 1 551 MB/s (SHA-NI) → I/O-gebunden; BLAKE3 ohne Vorteil (Spalte vorbereitet).

## 6. Abnahmekriterien
| Kriterium | Status | Nachweis / Lücke |
|---|---|---|
| 5 unsaubere Trennungen ohne Korruption | **TEILWEISE** (Software BESTANDEN) | 150 harte Kills ohne Korruption/Verlust. Offen: physisches USB-Abziehen (NTFS + exFAT). Harness `scripts/crash-sim.ts` akzeptiert USB-Pfad. |
| Relink-freies Öffnen bei anderem Laufwerksbuchstaben | **BESTANDEN** | subst + anderes physisches Laufwerk; 0 absolute Pfade |
| Lokale Caches beim Vorbereiten getrennt | **BESTANDEN** | Cache in %LOCALAPPDATA%; prepare blockiert Cache-Ordner in Bibliothek |
| Benchmark Treiber/Journal | **BESTANDEN** (interne NVMe) | externe SSD offen |
| Lock/Stale/Übernahme/Read-only | **BESTANDEN** | Tests grün |

## 7. Risiken
1. Explorer-Kopie einer geöffneten Bibliothek → Lock + „Vorbereiten“ + UI-Hinweis.
2. Keine Seitenprüfsummen in SQLite → Transfer-Prüfsumme, Backups.
3. Echtes Abziehen/Stromverlust nicht getestet.
4. exFAT (für Win↔Mac praktisch Pflicht) nicht getestet; DELETE dort klar besser als WAL.
5. Uhrabweichung zwischen Rechnern → bei Fremd-Host-Lock in UI nachfragen.
6. Lock-TOCTOU → `requestSingleInstanceLock`; MCP über Engine/IPC.
7. Neuere Schemaversion → nur lesend öffnen.

## 8. Architekturempfehlung
1. Ordner `*.library` + `library.json` + eine SQLite-DB, Copy-first `originals/`, relative POSIX-Referenzen, UUIDv7.
2. `node:sqlite` (Fallback better-sqlite3 13), DELETE + FULL + EXCLUSIVE + FK + STRICT.
3. Ein schreibender Prozess pro Bibliothek; UI/MCP/Render-Worker über Engine bzw. IPC.
4. Lokale Cache-DB (WAL) für Proxys/Thumbs/Waveforms/Tiles.
5. Import-Protokoll mit Intent-Zeile.
6. Beim Öffnen: Lock, Hot-Journal, Recovery, Transfer-Prüfsumme, Schemaversion.

### 8.1 DB-Tabellen (Schema v1, src/schema.ts)
meta · device · import_batch · media_asset · media_file (rel_path UNIQUE, sha256, blake3) · telemetry_source · telemetry_stream (quality measured/interpolated/estimated/fallback) · skiday · project · project_media · project_telemetry · sync_offset (offset_ms, drift_ppm, anchors_json) · run · sequence / sequence_item · widget / widget_set / widget_set_item · map_scene · render_job · library_event.

## 9. Dateien
`src/{ids,relpath,db,schema,lock,cache,library,recovery,prepare,index}.ts` · `test/*.test.ts` (32 Tests, `npm test`) · `scripts/{bench,crash-sim,crash-writer,corrupt-sim,drive-letter,readonly-hot-journal}.ts`.

**Benötigt für den Abschluss:** reale externe SSD (exFAT + NTFS), echte GoPro-/X6-SD-Karte, später MacBook M5 Pro.
