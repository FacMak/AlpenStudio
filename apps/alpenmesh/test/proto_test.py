#!/usr/bin/env python3
"""Protokolltest gegen simdev (gleicher amlib.h-Code wie im Geraet)."""
import os, sys, json, time, zlib, subprocess, shutil, tty, select

card = '/tmp/am_card'
shutil.rmtree(card, ignore_errors=True); os.makedirs(card + '/Musik/Rock')
open(card + '/Musik/a.mp3', 'wb').write(os.urandom(1000))
open(card + '/Musik/Rock/b.mp3', 'wb').write(os.urandom(2000))
open(card + '/notiz.txt', 'w').write('hallo')

sim = subprocess.Popen(['./simdev', card], stdout=subprocess.PIPE, stderr=open('/tmp/sim.log', 'w'), text=True)
port = sim.stdout.readline().strip()
fd = os.open(port, os.O_RDWR | os.O_NOCTTY); tty.setraw(fd)
buf = b''
fails = 0

def readline(timeout=5):
    global buf
    end = time.time() + timeout
    while b'\n' not in buf:
        r, _, _ = select.select([fd], [], [], max(0, end - time.time()))
        if not r: raise TimeoutError('keine Antwort')
        buf += os.read(fd, 65536)
    l, buf = buf.split(b'\n', 1)
    return l.decode('utf-8')

def reply(timeout=5):
    while True:
        l = readline(timeout)
        if l.startswith('='): return json.loads(l[1:])
        print('   (log)', l)

def cmd(c, timeout=5):
    os.write(fd, (c + '\n').encode()); return reply(timeout)

def check(name, cond, info=''):
    global fails
    print(('OK   ' if cond else 'FAIL ') + name + ('' if cond else '  -> ' + str(info)))
    if not cond: fails += 1

def put(path, data, crc=None, chunked_send=None):
    crc = zlib.crc32(data) if crc is None else crc
    r = cmd(f'PUT {len(data)} {crc:08x} {path}')
    if not r.get('ok'): return r
    ch = r['chunk']; off = 0
    while off < len(data):
        part = data[off:off + ch]; os.write(fd, part); off += len(part)
        l = readline(10)
        if l.startswith('='): return json.loads(l[1:])
        assert l == f'+{off}', l
    return reply(10)

r = cmd('HELLO'); check('HELLO', r['ok'] and r['dev'] == 'AlpenMesh Light 2' and r['proto'] == 1, r)
r = cmd('hello'); check('Kleinschreibung', r['ok'])
r = cmd('STATUS'); check('STATUS', r['ok'] and r['tracks'] == 2 and 'vbat' in r and r['pct'] > 0, r)
r = cmd('GET'); check('GET', r['ok'] and r['set']['vol'] == 10 and r['set']['shuffle'] is True, r)
r = cmd('SET bass 5'); check('SET bass', r['ok'] and r['set']['bass'] == 5, r)
r = cmd('SET bass 20'); check('SET bass zu gross', not r['ok'], r)
r = cmd('SET bass x'); check('SET bass keine Zahl', not r['ok'], r)
r = cmd('SET volMax 8'); check('SET volMax kappt vol', r['ok'] and r['set']['vol'] == 8, r)
r = cmd('SET name Markus Helm'); check('SET name mit Leerzeichen', r['ok'] and r['set']['name'] == 'Markus Helm', r)
r = cmd('SET name ' + 'x' * 30); check('SET name zu lang', not r['ok'], r)
r = cmd('SET mono 1'); check('SET mono', r['ok'] and r['set']['mono'] is True, r)
r = cmd('SET folder /Musik/'); check('SET folder normalisiert', r['ok'] and r['set']['folder'] == '/Musik', r)
r = cmd('SET folder Musik'); check('SET folder ohne /', not r['ok'], r)
r = cmd('SET quatsch 1'); check('SET unbekannt', not r['ok'], r)
r = cmd('CMD vol 9'); check('CMD vol ueber Grenze', not r['ok'], r)
r = cmd('CMD vol 5'); check('CMD vol', r['ok'], r)
r = cmd('CMD play'); check('CMD play', r['ok'])
r = cmd('CMD track 7'); check('CMD track ungueltig', not r['ok'], r)
r = cmd('CMD fliegen'); check('CMD unbekannt', not r['ok'], r)
r = cmd('TRACKS'); check('TRACKS', r['ok'] and r['tracks'] == ['/Musik/Rock/b.mp3', '/Musik/a.mp3'], r)
r = cmd('LS /'); check('LS /', r['ok'] and {'n': 'Musik', 'd': True} in r['items'] and {'n': 'notiz.txt', 's': 5} in r['items'], r)
r = cmd('LS /Musik'); check('LS /Musik', r['ok'] and len(r['items']) == 2, r)
r = cmd('LS /gibtsnicht'); check('LS fehlender Ordner', not r['ok'], r)
r = cmd('LS /../etc'); check('LS .. verboten', not r['ok'], r)
r = cmd('CARD'); check('CARD waehrend Wiedergabe ohne free', r['ok'] and 'free' not in r and r['total'] > 0, r)
r = cmd('CMD pause'); r = cmd('CARD'); check('CARD in Pause mit free', r['ok'] and r['free'] > 0, r)

# Dateien
data = os.urandom(50_000)
r = put('/Neu/Ünterordner/Lied mit Leerzeichen ä.mp3', data)
check('PUT 50 kB (Umlaute, Leerzeichen, neue Ordner)', r.get('ok'), r)
check('PUT Inhalt identisch', open(card + '/Neu/Ünterordner/Lied mit Leerzeichen ä.mp3', 'rb').read() == data)
big = os.urandom(16384 * 3)                   # genau 3 Bloecke
r = put('/big.mp3', big); check('PUT genau 3 Bloecke', r.get('ok') and open(card + '/big.mp3', 'rb').read() == big, r)
r = put('/leer.mp3', b''); check('PUT 0 Byte', r.get('ok') and os.path.getsize(card + '/leer.mp3') == 0, r)
r = put('/x.mp3', os.urandom(40000), crc=0x1234); check('PUT falsche CRC abgelehnt', not r.get('ok') and not os.path.exists(card + '/x.mp3') and not os.path.exists(card + '/x.mp3.part'), r)
r = put('/big.mp3', data); check('PUT ueberschreibt', r.get('ok') and open(card + '/big.mp3', 'rb').read() == data, r)
r = put('/Musik', b'abc'); check('PUT auf Ordnernamen abgelehnt', not r.get('ok'), r)
r = put('\\Win\\pfad.mp3', b'abc'); check('PUT Backslash-Pfad', r.get('ok') and os.path.exists(card + '/Win/pfad.mp3'), r)
# Zeitueberschreitung: nur Teil senden
r = cmd(f'PUT 30000 {zlib.crc32(os.urandom(1)):08x} /abbruch.mp3'); os.write(fd, b'x' * 1000)
r = reply(15); check('PUT Zeitueberschreitung', not r['ok'] and 'Zeit' in r['err'] and not os.path.exists(card + '/abbruch.mp3.part'), r)
r = cmd('HELLO'); check('nach Abbruch wieder synchron', r['ok'], r)
# GETF
os.write(fd, b'GETF /big.mp3\n'); r = reply()
n = r['size']; got = b''
while len(got) + len(buf) < n:
    rr, _, _ = select.select([fd], [], [], 5); buf += os.read(fd, 65536)
got = buf[:n]; buf = buf[n:]
r2 = reply(); check('GETF', r['ok'] and got == data and r2['crc'] == f'{zlib.crc32(data):08x}', r2)
r = cmd('GETF /fehlt.mp3'); check('GETF fehlt', not r['ok'])
r = cmd('MKDIR /A/B/C'); check('MKDIR verschachtelt', r['ok'] and os.path.isdir(card + '/A/B/C'), r)
r = cmd('MV /big.mp3\t/A/B/C/gross.mp3'); check('MV in Ordner', r['ok'] and os.path.exists(card + '/A/B/C/gross.mp3'), r)
r = cmd('MV /notiz.txt\t/A/B/C/gross.mp3'); check('MV Ziel existiert', not r['ok'], r)
r = cmd('MV /notiz.txt /a'); check('MV ohne Tab', not r['ok'], r)
r = cmd('RM /A'); check('RM rekursiv', r['ok'] and not os.path.exists(card + '/A'), r)
r = cmd('RM /'); check('RM / verboten', not r['ok'], r)
r = cmd('RM /gibtsnicht'); check('RM fehlt', not r['ok'], r)
r = cmd('RESCAN'); check('RESCAN (Ordner /Musik)', r['ok'] and r['tracks'] == 2, r)
r = cmd('SET folder '); r = cmd('RESCAN'); check('RESCAN ganze Karte', r['ok'] and r['tracks'] == 5, r)
r = cmd('X' * 600); check('ueberlange Zeile', not r['ok'], r)
os.write(fd, b'HELLO\nSTATUS\n'); a = reply(); b = reply(); check('zwei Befehle in einem Paket', a.get('dev') and 'vbat' in b)
r = cmd('FACTORY'); check('FACTORY behaelt Name', r['ok'] and r['set']['name'] == 'Markus Helm' and r['set']['bass'] == 0, r)
r = cmd('NIX'); check('unbekannter Befehl', not r['ok'])

# Durchsatz (nur Simulator; am Geraet begrenzt USB Full Speed + SD-Karte)
d = os.urandom(4_000_000); t = time.time(); r = put('/speed.mp3', d); dt = time.time() - t
check(f'PUT 4 MB ({4/dt:.1f} MB/s im Simulator)', r.get('ok'))
sim.kill()
print('\nFEHLER:', fails)
sys.exit(1 if fails else 0)
