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

sim = subprocess.Popen(['./simdev', card], stdout=subprocess.PIPE, stderr=open('/tmp/e2e_sim.log', 'w'), text=True)
port = sim.stdout.readline().strip()
cfg = '/tmp/e2e_cfg'; shutil.rmtree(cfg, ignore_errors=True)
env = dict(os.environ, AM_PORT=port, AM_NO_WINDOW='1', AM_UF2_DIR=uf2dir, XDG_CONFIG_HOME=cfg)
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
    check('keine JavaScript-Fehler', not errs, errs)
    b.close()
app.kill()
print('\nFEHLER:', fails); sys.exit(1 if fails else 0)
