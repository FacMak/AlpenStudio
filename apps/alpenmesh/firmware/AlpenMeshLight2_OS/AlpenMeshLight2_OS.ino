/*
  AlpenMesh Light 2 OS 2.0.0 - Betriebssystem fuer den MP3-Player im Skihelm (25.11.2026)
  Der ganze Code steht in os.cpp (Geraet) und amlib.h (Protokoll, Einstellungen, Klang - auch am PC getestet).
  Diese Datei bleibt absichtlich leer, damit die Arduino-Vorverarbeitung nichts veraendert.

  Hardware: AlpenMesh Light 2 Rev A (gleiche GPIOs wie Light Mini Rev C, laeuft auf beiden).
  Kompilieren: Arduino-Pico 6.3.2 + ESP8266Audio 2.4.1, Board "Generic RP2040", 133 MHz, "2MB (no FS)",
               Boot Stage 2 "W25Q080 QSPI /4", USB Stack "Pico SDK"  ->  firmware\FIRMWARE_AUFSPIELEN.bat

  Bedienung (wie Light Mini C6, dazu Neues mit *)
    Play  (aus)  : ca. 1 s halten = Einschalten
    Play  kurz   : Play / Pause                Play lang (2 s) : Ausschalten
    +     kurz   : lauter                      + lang          : naechstes Lied
    -     kurz   : leiser                      - lang          : voriges Lied
  * + und - kurz zusammen : Akkustand als Pieptoene (4 = voll ... 1 = fast leer)
    + und - 3 s zusammen (am USB) : Bootloader (Laufwerk RPI-RP2)
  * Pieptoene: Ein/Aus, Lautstaerke-Grenze erreicht, Akku fast leer (alle 5 min), Karte gezogen
  * Fortsetzen an der letzten Stelle im Lied, Klang (Bass/Hoehen), Balance, Mono, Lautstaerke-Grenze,
    Start-Lautstaerke, Ordner-Auswahl, Selbstabschaltung, LED - alles in der PC-App "AlpenMesh Studio".
  * Am PC: Zugriff nur ueber die App (Lieder hochladen/loeschen, Einstellungen, Status, Firmware-Update).
*/
