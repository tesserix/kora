"""Pull each layer PNG out of a Flow 'SVG' (raster layers wrapped in SVG) and write trimmed, small PNGs.

usage: extract.py <svg> <outdir>
Writes <outdir>/<layer>.png (full canvas, scaled) and prints each layer's bbox on the 1920x1080 canvas.
"""
import base64, io, re, sys
from pathlib import Path
from PIL import Image

svg, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
text = svg.read_text()
for m in re.finditer(r'<g id="subject-([^"]+)"[^>]*>\s*<image ([^>]*?)href="data:image/(png|jpeg);base64,([^"]+)"', text):
    name, attrs, kind, data = m.group(1), m.group(2), m.group(3), m.group(4)
    img = Image.open(io.BytesIO(base64.b64decode(data))).convert('RGBA')
    img = img.resize((1920, 1080), Image.LANCZOS)
    bbox = img.getchannel('A').getbbox()
    img.save(out / f'{name}.png')
    print(name, kind, bbox, attrs.strip()[:60])
