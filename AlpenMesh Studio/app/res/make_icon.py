# App-Icon neu erzeugen: python3 res/make_icon.py (braucht Pillow). Schreibt ui/icon.png, res/icon.ico, res/icon.icns, res/icon512.png
import os
from PIL import Image, ImageDraw, ImageFilter
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
S = 1024
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
# Hintergrund: abgerundetes Quadrat mit Verlauf (Himmelblau -> Tiefblau)
grad = Image.new('RGBA', (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / S
    c = (int(40 + (8 - 40) * t), int(140 + (70 - 140) * t), int(235 + (170 - 235) * t), 255)
    gd.line([(0, y), (S, y)], fill=c)
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=255)
img.paste(grad, (0, 0), mask)
d = ImageDraw.Draw(img)
# Berge
d.polygon([(110, 800), (420, 360), (560, 560), (650, 450), (914, 800)], fill=(255, 255, 255, 255))
d.polygon([(420, 360), (350, 460), (395, 450), (440, 490), (475, 440)], fill=(200, 225, 250, 255))
# Boden-Abschluss in Maskenform
clip = Image.new('L', (S, S), 0); ImageDraw.Draw(clip).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=255)
# Musiknote rechts oben
d.ellipse([640, 300, 760, 390], fill=(255, 255, 255, 255))
d.rectangle([735, 140, 765, 345], fill=(255, 255, 255, 255))
d.polygon([(765, 140), (870, 190), (870, 245), (765, 200)], fill=(255, 255, 255, 255))
out = Image.new('RGBA', (S, S), (0, 0, 0, 0)); out.paste(img, (0, 0), clip)
out.resize((256, 256), Image.LANCZOS).save('ui/icon.png')
out.save('res/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
out.save('res/icon.icns')
out.resize((512, 512), Image.LANCZOS).save('res/icon512.png')
print('ok')
