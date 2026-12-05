#!/usr/bin/env python3
"""Ende-zu-Ende: AlpenMesh Studio (echtes Programm) <-> Simulator (amlib.h), bedient ueber die echte Oberflaeche."""
import os, sys, time, json, shutil, subprocess, urllib.request, zlib
HERE = os.path.dirname(os.path.abspath(__file__))
STUDIO = os.environ.get('STUDIO_BIN', os.path.join(HERE, 'studio_test'))
CHROME = os.environ.get('CHROME')  # leer = Playwright-Chromium
from playwright.sync_api import sync_playwright

card = '/tmp/e2e_card'; shutil.rmtree(card, ignore_errors=True); os.makedirs(card + '/Musik')
open(card + '/Musik/alt.mp3', 'wb').write(os.urandom(3000))
up = '/tmp/e2e_up'; shutil.rmtree(up, ignore_errors=True); os.makedirs(up + '/Album Ä/CD1')
files = {'Lied eins.mp3': os.urandom(200_000), 'Album Ä/CD1/zwei.mp3': os.urandom(70_000), 'Album Ä/cover.jpg': b'x' * 100, 'kaputt.m4a': b'm4a'}
for k, v in files.items(): open(os.path.join(up, k), 'wb').write(v)
subprocess.run(['ffmpeg','-loglevel','error','-y','-f','lavfi','-i','sine=frequency=440:duration=3','-c:a','aac','/tmp/echt.m4a'], check=True)
uf2dir = '/tmp/e2e_rp2'; shutil.rmtree(uf2dir, ignore_errors=True); os.makedirs(uf2dir)
shots = os.path.join(HERE, 'shots'); os.makedirs(shots, exist_ok=True)

# Eigene Musik (Playlist-Link): echte Dateien mit Tags + nachgebildeter Spotify-Server
lib = '/tmp/e2e_lib'; shutil.rmtree(lib, ignore_errors=True); os.makedirs(lib + '/Wolfgang Ambros/Live'); os.makedirs(lib + '/Gekauft')
def mkaudio(path, title, artist, codec):
    subprocess.run(['ffmpeg','-loglevel','error','-y','-f','lavfi','-i','sine=frequency=330:duration=2','-c:a',codec,'-metadata','title='+title,'-metadata','artist='+artist,path], check=True)
mkaudio(lib + '/Gekauft/a.mp3', "Don't Stop Me Now - Remastered 2011", 'Queen', 'libmp3lame')
mkaudio(lib + '/Gekauft/b.m4a', 'Layla', 'DJ Robin & Schürze', 'aac')
mkaudio(lib + '/Wolfgang Ambros/Live/03 Schifoan.mp3', 'Schifoan', 'Wolfgang Ambros', 'libmp3lame')
open(lib + '/Gekauft/Dua Lipa - Levitating.m4p', 'wb').write(b'geschuetzt')   # Apple-Music-Abo: darf nicht kopiert werden
import http.server, threading, urllib.parse
class FakeSpotify(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, obj=None, loc=None):
        self.send_response(code)
        if loc: self.send_header('Location', loc)
        self.send_header('Content-Type', 'application/json'); self.end_headers()
        if obj is not None: self.wfile.write(json.dumps(obj).encode())
    def do_GET(self):
        u = urllib.parse.urlparse(self.path); q = urllib.parse.parse_qs(u.query)
        if u.path == '/authorize':   # Nutzer meldet sich an -> Rueckleitung zu AlpenMesh
            return self.send(302, loc=q['redirect_uri'][0] + '?code=C0DE&state=' + q['state'][0])
        if self.headers.get('Authorization') != 'Bearer AT': return self.send(401, {})
        if u.path == '/v1/playlists/SKI1234567890': return self.send(200, {'name': 'Skitag 2026'})
        if u.path == '/v1/playlists/SKI1234567890/items':
            return self.send(200, {'next': None, 'items': [{'item': {'type': 'track', 'name': n, 'artists': [{'name': a} for a in arts]}} for n, arts in [
                ('Schifoan', ['Wolfgang Ambros']), ('Layla', ['DJ Robin', 'Schürze']), ("Don't Stop Me Now - 2011 Remaster", ['Queen']),
                ('Levitating', ['Dua Lipa']), ('Gibt es nicht', ['Niemand'])]]})
        self.send(404, {})
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); f = urllib.parse.parse_qs(self.rfile.read(n).decode())
        if f.get('code') == ['C0DE'] and f.get('code_verifier'): return self.send(200, {'access_token': 'AT', 'refresh_token': 'RT', 'expires_in': 3600})
        self.send(400, {'error': 'invalid_grant'})
fake = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FakeSpotify); threading.Thread(target=fake.serve_forever, daemon=True).start()
fakeURL = 'http://127.0.0.1:%d' % fake.server_address[1]

sim = subprocess.Popen(['./simdev', card], stdout=subprocess.PIPE, stderr=open('/tmp/e2e_sim.log', 'w'), text=True)
port = sim.stdout.readline().strip()
cfg = '/tmp/e2e_cfg'; shutil.rmtree(cfg, ignore_errors=True); shutil.rmtree('/tmp/e2e_home', ignore_errors=True); os.makedirs('/tmp/e2e_home')
env = dict(os.environ, AM_PORT=port, AM_NO_WINDOW='1', AM_UF2_DIR=uf2dir, XDG_CONFIG_HOME=cfg, AM_SPOTIFY_TEST=fakeURL, HOME='/tmp/e2e_home')
app = subprocess.Popen([STUDIO], stdout=subprocess.PIPE, env=env, text=True)
url = app.stdout.readline().strip()
fails = 0
def check(name, cond, info=''):
    global fails
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  -> ' + str(info))); fails += 0 if cond else 1

# Sicherheit: ohne Token / mit fremdem Host kein Zugriff
def raw(path, headers):
    try: return urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391' + path, headers=headers)).status
    except urllib.error.HTTPError as e: return e.code
tok = url.split('t=')[1]
check('API ohne Token abgelehnt', raw('/api/state', {}) == 403)
check('API mit fremdem Host abgelehnt (DNS-Rebinding)', raw('/api/state', {'X-AM-Token': tok, 'Host': 'evil.com:47391'}) == 403)
check('API mit Token ok', raw('/api/state', {'X-AM-Token': tok}) == 200)
check('zweiter Start beendet sich sofort (eine Instanz)', subprocess.run([STUDIO], env=env, timeout=10).returncode == 0)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox']) if CHROME else p.chromium.launch()
    pg = b.new_page(viewport={'width': 1180, 'height': 840}, accept_downloads=True, bypass_csp=True)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: m.type == 'error' and errs.append(m.text))
    pg.goto(url)
    pg.wait_for_selector('#hConn:text("Verbunden")', timeout=15000)
    check('verbunden', True)
    pg.wait_for_function("document.querySelector('#pState').textContent !== '-'")
    check('Status: Name im Kopf', 'AlpenMesh' in pg.inner_text('#hName'), pg.inner_text('#hName'))
    check('Akku angezeigt', '%' in pg.inner_text('#bPct'))
    pg.screenshot(path=shots + '/1_wiedergabe.png')
    pg.click('#pPP'); time.sleep(1.5)
    check('Play-Knopf -> spielt', pg.text_content('#pState') == 'Spielt', pg.text_content('#pState'))
    pg.click('text=Akkustand piepen'); time.sleep(0.5)
    # Musik
    pg.click('nav button[data-t=music]'); pg.wait_for_selector('text=Musik', timeout=5000)
    pg.wait_for_selector('#files a:text("Musik")')
    check('Dateiliste zeigt Ordner Musik', True)
    pg.screenshot(path=shots + '/2_musik.png')
    pg.set_input_files('#upFiles', [os.path.join(up, 'Lied eins.mp3'), os.path.join(up, 'kaputt.m4a'), '/tmp/echt.m4a'])
    pg.wait_for_selector('#qTitle:text-matches("Fertig")', timeout=30000)
    q = pg.inner_text('#qList')
    check('MP3 hochgeladen', open(card + '/Lied eins.mp3', 'rb').read() == files['Lied eins.mp3'])
    check('kaputte m4a sauber abgelehnt', 'Umwandeln fehlgeschlagen' in q, q)
    mp=open(card+'/echt.mp3','rb').read() if os.path.exists(card+'/echt.mp3') else b''
    pr=subprocess.run(['ffprobe','-v','error','-show_entries','stream=codec_name,sample_rate,channels,bit_rate','-of','csv=p=0',card+'/echt.mp3'],capture_output=True,text=True).stdout.strip()
    check('echte m4a -> MP3 umgewandelt (128k, 44,1 kHz, Stereo)', pr.startswith('mp3,44100,2,128000'), pr)
    pg.screenshot(path=shots + '/3_upload.png')
    pg.set_input_files('#upDir', up)   # ganzer Ordner (webkitdirectory)
    pg.wait_for_selector('#qTitle:text-matches("Fertig")', timeout=30000); time.sleep(0.5)
    check('Ordner-Upload mit Unterordnern', open(card + '/e2e_up/Album Ä/CD1/zwei.mp3', 'rb').read() == files['Album Ä/CD1/zwei.mp3'],
          os.listdir(card))
    check('Nicht-Audio (cover.jpg) uebersprungen', not os.path.exists(card + '/e2e_up/Album Ä/cover.jpg'))
    # Ordner anlegen + loeschen
    pg.once('dialog', lambda d: d.accept('Neuer Ordner X')); pg.click('text=Neuer Ordner'); time.sleep(0.8)
    check('Ordner anlegen', os.path.isdir(card + '/Neuer Ordner X'))
    row = pg.locator('#files tr', has_text='Neuer Ordner X')
    pg.once('dialog', lambda d: d.accept()); row.locator('button[title=Löschen]').click(); time.sleep(1.2)
    check('Ordner loeschen', not os.path.exists(card + '/Neuer Ordner X'))
    # Herunterladen
    with pg.expect_download() as dl:
        pg.locator('#files tr', has_text='Lied eins.mp3').locator('button[title="Auf den PC laden"]').click()
    path = dl.value.path()
    check('Herunterladen identisch', open(path, 'rb').read() == files['Lied eins.mp3'])
    # Umbenennen
    pg.once('dialog', lambda d: d.accept('Lied 1.mp3')); pg.locator('#files tr', has_text='Lied eins.mp3').locator('button[title^=Umbenennen]').click(); time.sleep(1)
    check('Umbenennen', os.path.exists(card + '/Lied 1.mp3') and not os.path.exists(card + '/Lied eins.mp3'))
    # Wiedergabeliste
    pg.click('#mListB'); pg.wait_for_selector('#tracks tr'); n = pg.locator('#tracks tr').count()
    check('Wiedergabeliste: 5 Lieder', n == 5, n)
    pg.screenshot(path=shots + '/4_liste.png')
    # Klang
    pg.click('nav button[data-t=sound]'); pg.click('text=Helm (Bass + Höhen)'); time.sleep(1)
    st = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391/api/dev', data=b'{"cmd":"GET"}', headers={'X-AM-Token': tok})).read())
    check('Vorlage Helm -> Bass 4 / Hoehen 3', st['set']['bass'] == 4 and st['set']['treble'] == 3, st['set'])
    pg.screenshot(path=shots + '/5_klang.png')
    # Einstellungen
    pg.click('nav button[data-t=settings]'); time.sleep(0.8)
    pg.select_option('#eOff', '30'); pg.uncheck('#eBeep', force=True) if False else pg.click('#eBeep + i'); time.sleep(0.8)
    pg.fill('#eName', 'Markus Helm'); pg.click('text=Speichern'); time.sleep(0.8)
    pg.select_option('#eFolder', '/Musik'); time.sleep(0.8)
    st = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391/api/dev', data=b'{"cmd":"GET"}', headers={'X-AM-Token': tok})).read())['set']
    check('Einstellungen gespeichert (autoOff, beeps, name, folder)', st['autoOff'] == 30 and st['beeps'] is False and st['name'] == 'Markus Helm' and st['folder'] == '/Musik', st)
    pg.screenshot(path=shots + '/6_einstellungen.png')
    # Playlist-Link: eigene Musik einstellen, Spotify anmelden, Playlist abgleichen und uebertragen
    pg.click('nav button[data-t=pl]')
    pg.fill('#libAdd', lib); pg.click('text=Hinzufügen')
    pg.wait_for_selector('#libInfo:text-matches("4 Musikdateien")', timeout=15000)
    check('Musikordner eingelesen, geschützte Datei erkannt', '1 davon kopiergeschützt' in pg.inner_text('#libInfo'), pg.inner_text('#libInfo'))
    pg.fill('#spId', '0123456789abcdef0123456789abcdef'); pg.click('#spLogin')
    pg.wait_for_selector('#spLinkA', timeout=5000); time.sleep(1.5)   # Link muss stehen bleiben (Statusabfrage)
    authURL = pg.get_attribute('#spLinkA', 'href')
    check('Anmelde-Link mit PKCE und Rückleitung 127.0.0.1:47391', 'code_challenge_method=S256' in authURL and 'redirect_uri=http%3A%2F%2F127.0.0.1%3A47391%2Fspotify%2Fcallback' in authURL, authURL)
    br = b.new_page(); br.goto(authURL)   # "Browser" des Nutzers
    check('Rückleitung zeigt „Mit Spotify verbunden“', 'Mit Spotify verbunden' in br.inner_text('body'), br.inner_text('body')); br.close()
    pg.wait_for_selector('#spOn:not([hidden])', timeout=8000)
    check('Spotify angemeldet', True)
    pg.fill('#plUrl', 'https://open.spotify.com/playlist/SKI1234567890?si=x'); pg.click('#plGo')
    pg.wait_for_selector('#plRes:not([hidden])', timeout=15000)
    summ = pg.inner_text('#plSum')
    check('Playlist: 3 von 5 gefunden, 1 geschützt', '3 von 5' in summ and '1 nur kopiergeschützt' in summ, summ)
    check('Playlist-Name als Ordner', pg.input_value('#plFolder') == 'Skitag 2026')
    pg.screenshot(path=shots + '/9_playlist.png')
    # Eigene Musikquelle: erst keine, dann Datei musikquelle.sh hinzufuegen -> fehlendes Lied wird geliefert
    check('Musikquelle: Hinweis „Noch keine Musikquelle“', 'Noch keine Musikquelle' in pg.inner_text('#srcInfo') and pg.is_disabled('#srcGo'), pg.inner_text('#srcInfo'))
    open(cfg + '/AlpenMeshStudio/musikquelle.sh', 'w').write("""#!/bin/sh
TAB="$(printf '\\t')"
while IFS="$TAB" read -r id titel inter album isrc dauer; do
  if [ "$titel" = "Gibt es nicht" ]; then
    ffmpeg -loglevel error -y -f lavfi -i sine=duration=2 -c:a libmp3lame -metadata title="$titel" -metadata artist="$inter" "$AM_TARGET/neu.mp3" </dev/null
    printf '%s\\t%s\\n' "$id" "$AM_TARGET/neu.mp3"
  else
    echo "{\\"id\\":\\"$id\\",\\"error\\":\\"nicht auf dem Server\\"}"
  fi
done < "$AM_TRACKS_TSV"
""")
    pg.click('nav button[data-t=music]'); pg.click('nav button[data-t=pl]'); time.sleep(0.8)
    check('Musikquelle erkannt, Knopf „(2)“', 'musikquelle.sh' in pg.inner_text('#srcInfo') and '(2)' in pg.inner_text('#srcGo') and pg.is_enabled('#srcGo'), pg.inner_text('#srcGo'))
    pg.click('#srcGo')
    pg.wait_for_selector('#srcMsg:text-matches("1 geholt")', timeout=20000)
    summ = pg.inner_text('#plSum')
    check('Musikquelle: 4 von 5 gefunden, 1 nicht geliefert', '4 von 5' in summ and '1 nicht geliefert' in pg.inner_text('#srcMsg'), summ + ' / ' + pg.inner_text('#srcMsg'))
    check('geliefertes Lied ausgewählt', pg.is_checked('#plRows tr:nth-child(5) input'))
    pg.screenshot(path=shots + '/9b_musikquelle.png')
    pg.click('#plCopyB')
    pg.wait_for_selector('#plProg:text-matches("Fertig")', timeout=60000); time.sleep(0.5)
    got = sorted(os.listdir(card + '/Skitag 2026')) if os.path.isdir(card + '/Skitag 2026') else []
    check('4 Lieder (3 eigene + 1 Musikquelle) in Playlist-Reihenfolge auf der Karte', got == ['01 Wolfgang Ambros - Schifoan.mp3', '02 DJ Robin, Schürze - Layla.mp3', "03 Queen - Don't Stop Me Now - 2011 Remaster.mp3", '04 Niemand - Gibt es nicht.mp3'], got)
    check('MP3 unverändert kopiert', os.path.exists(card + '/Skitag 2026/01 Wolfgang Ambros - Schifoan.mp3') and
          open(card + '/Skitag 2026/01 Wolfgang Ambros - Schifoan.mp3', 'rb').read() == open(lib + '/Wolfgang Ambros/Live/03 Schifoan.mp3', 'rb').read())
    pr = subprocess.run(['ffprobe','-v','error','-show_entries','stream=codec_name','-of','csv=p=0',card + '/Skitag 2026/02 DJ Robin, Schürze - Layla.mp3'],capture_output=True,text=True).stdout.strip()
    check('m4a -> MP3 umgewandelt', pr == 'mp3', pr)
    st = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391/api/dev', data=b'{"cmd":"GET"}', headers={'X-AM-Token': tok})).read())['set']
    check('Abspielordner = Playlist, Zufall aus', st['folder'] == '/Skitag 2026' and st['shuffle'] is False, st)
    check('Musikdateien unverändert', open(lib + '/Gekauft/Dua Lipa - Levitating.m4p', 'rb').read() == b'geschuetzt' and len(os.listdir(lib + '/Gekauft')) == 3)
    pg.screenshot(path=shots + '/10_playlist_fertig.png')
    # fremde Datei ueber die Schnittstelle: abgelehnt
    r = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391/api/pl/copy', data=json.dumps({'src': '/etc/passwd', 'folder': 'x', 'no': 1, 'total': 1, 'title': 'x'}).encode(), headers={'X-AM-Token': tok})).read())
    check('nur Dateien aus den Musikordnern kopierbar', not r['ok'] and 'nicht in deiner' in r['err'], r)
    r = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391/api/pl/copy', data=json.dumps({'src': lib + '/Gekauft/Dua Lipa - Levitating.m4p', 'folder': 'x', 'no': 1, 'total': 1, 'title': 'x'}).encode(), headers={'X-AM-Token': tok})).read())
    check('kopiergeschützte Datei abgelehnt', not r['ok'] and 'geschützt' in r['err'], r)
    check('Rückleitung ohne gültigen state abgelehnt', 'fehlgeschlagen' in urllib.request.urlopen('http://127.0.0.1:47391/spotify/callback?code=x&state=y').read().decode())
    # Titelliste einfuegen (ohne Dienst)
    pg.click('text=… oder Titelliste einfügen'); pg.fill('#plText', 'Queen - Don\'t Stop Me Now\nUnbekannt - Nix')
    pg.click('text=Liste abgleichen'); pg.wait_for_selector('#plSum:text-matches("1 von 2")', timeout=10000)
    check('Titelliste: 1 von 2 gefunden', True)
    # Alle Songs loeschen: nur MP3 weg, andere Dateien und vorher leere Ordner bleiben, leer gewordene Ordner weg
    os.makedirs(card + '/Leer bleibt'); open(card + '/notiz.txt', 'w').write('x'); open(card + '/e2e_up/liesmich.txt', 'w').write('x')
    def mp3s(): return [os.path.join(r, f) for r, _, fs in os.walk(card) for f in fs if f.lower().endswith('.mp3')]
    n0 = len(mp3s())
    pg.click('nav button[data-t=music]'); pg.click('#mFilesB'); time.sleep(0.5)
    with pg.expect_event('dialog', timeout=20000) as di: pg.click('#delAll')
    di.value.dismiss(); pg.wait_for_timeout(1000)
    check('Alle Songs loeschen: Abbrechen loescht nichts', len(mp3s()) == n0 and n0 > 3, n0)
    with pg.expect_event('dialog', timeout=20000) as di: pg.click('#delAll')
    check('Rueckfrage nennt Anzahl', str(n0) + ' Lieder' in di.value.message, di.value.message); di.value.accept()
    pg.wait_for_selector('#qTitle:text-matches("Fertig: .* Lieder gelöscht")', timeout=30000); time.sleep(1.5)
    check('Alle Songs geloescht', not mp3s(), mp3s())
    check('andere Dateien bleiben', os.path.exists(card + '/notiz.txt') and os.path.exists(card + '/e2e_up/liesmich.txt'))
    check('leer gewordene Ordner entfernt, Ordner mit anderen Dateien und leere Ordner bleiben',
          not os.path.exists(card + '/Musik') and not os.path.exists(card + '/e2e_up/Album Ä') and os.path.isdir(card + '/e2e_up')
          and os.path.isdir(card + '/Leer bleibt'), sorted(os.listdir(card)))
    pg.screenshot(path=shots + '/6b_alle_geloescht.png')
    st = json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:47391/api/dev', data=json.dumps({'cmd': 'TRACKS'}).encode(),
          headers={'X-AM-Token': tok, 'Content-Type': 'application/json'})).read())
    check('Wiedergabeliste danach leer', st.get('ok') and not st.get('tracks'), st)
    # Firmware-Update ueber simuliertes Laufwerk RPI-RP2
    pg.click('nav button[data-t=device]'); time.sleep(0.5)
    pg.once('dialog', lambda d: d.accept()); pg.click('text=Firmware aktualisieren')
    time.sleep(2); open(uf2dir + '/INFO_UF2.TXT', 'w').write('UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n')
    pg.wait_for_selector('#fMsg:text-matches("FERTIG|FEHLER|nicht gemeldet")', timeout=40000)
    msg = pg.inner_text('#fMsg')
    fw = open(os.path.join(HERE, '..', 'app', 'fw', 'AlpenMeshLight2_OS.uf2'), 'rb').read()
    check('Firmware-Update: BOOTSEL gesendet', 'BOOTSEL' in open('/tmp/e2e_sim.log').read())
    check('Firmware-Update: UF2 kopiert', os.path.exists(uf2dir + '/AlpenMeshLight2_OS.uf2') and open(uf2dir + '/AlpenMeshLight2_OS.uf2', 'rb').read() == fw, msg)
    check('Firmware-Update: Meldung FERTIG', 'FERTIG' in msg, msg)
    pg.wait_for_selector('#log:text-matches("verbunden")'); pg.screenshot(path=shots + '/7_geraet.png')
    # Geraet abziehen -> Overlay
    time.sleep(7); sim.kill(); time.sleep(4)
    check('abgezogen -> "Geraet anstecken"', pg.is_visible('#over') and 'Suche' in pg.inner_text('#hConn'), pg.inner_text('#hConn'))
    pg.screenshot(path=shots + '/8_getrennt.png')
    # Playlists ohne Geraet: Bereich bleibt bedienbar, Abgleich geht, Uebertragen wartet aufs Geraet
    pg.click('nav button[data-t=pl]'); time.sleep(0.5)
    check('Playlists ohne Gerät: kein „Gerät anstecken“-Vorhang', not pg.is_visible('#over'))
    pg.fill('#plText', 'Wolfgang Ambros - Schifoan\nQueen - Bohemian Rhapsody'); pg.click('text=Liste abgleichen')
    pg.wait_for_selector('#plSum:text-matches("1 von 2")', timeout=10000)
    btn = pg.inner_text('#plCopyB')
    check('ohne Gerät abgleichen, Übertragen gesperrt', 'Gerät anstecken' in btn and pg.is_disabled('#plCopyB'), btn)
    pg.screenshot(path=shots + '/11_playlist_ohne_geraet.png')
    pg.reload(); pg.click('nav button[data-t=pl]'); time.sleep(0.5)
    check('Playlist-Ergebnis bleibt nach Neuladen erhalten', '1 von 2' in pg.inner_text('#plSum'), pg.inner_text('#plSum'))
    pg.click('nav button[data-t=music]'); time.sleep(0.3)
    check('andere Bereiche ohne Gerät weiter mit Vorhang', pg.is_visible('#over'))
    check('keine JavaScript-Fehler', not errs, errs)
    b.close()
app.kill()
print('\nFEHLER:', fails); sys.exit(1 if fails else 0)
