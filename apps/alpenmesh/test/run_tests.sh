#!/bin/bash
# Alle Tests ohne Hardware: Klangfilter, 52 Protokolltests (Firmware-Code nativ als Simulator), Go-Tests (Playlist-Abgleich, Tags,
# Spotify nachgebildet), Ende-zu-Ende mit echter App + Oberflaeche.
# Braucht: C++-Compiler, Go, Python 3. Fuer e2e zusaetzlich: pip install playwright && playwright install chromium, ffmpeg/ffprobe.
#   ./run_tests.sh          alles
#   ./run_tests.sh quick    ohne Oberflaechentest
# Hinweis: Port 47391 muss frei sein (AlpenMesh Studio vorher schliessen).
set -euo pipefail
cd "$(dirname "$0")"
c++ -std=c++17 -O2 -o eqtest eqtest.cpp && ./eqtest
c++ -std=c++17 -O2 -fsanitize=address,undefined -o simdev simdev.cpp
python3 proto_test.py
[ "${1:-}" = "quick" ] && exit 0
(cd ../app && CGO_ENABLED=0 GOFLAGS=-mod=mod GOPROXY=off go test ./ && CGO_ENABLED=0 GOFLAGS=-mod=mod GOPROXY=off go build -o ../test/studio_test .)
python3 e2e.py
