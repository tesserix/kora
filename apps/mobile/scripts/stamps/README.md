# Stamp art

The art comes from Google Flow's SVG Editor (Nano Banana 3). Its "SVG" export is really PNG layers wrapped in an SVG file (about 40 MB each), so we extract the layers and ship small WebPs.

1. In Flow, generate a sheet: several landmarks on white, or several empty base stamps, in the shared kawaii-stamp style (plum outlines, cream border, scalloped edge). Download as SVG.
2. `python -I extract_layers.py <file.svg> layers/<name>`: writes one PNG per layer.
3. Add the city → layer entry to `LANDMARKS` in `build_assets.py`, then run
   `python -I build_assets.py ../../assets/stamps ../../src/constants/stamp-art.ts layers`.

Needs Pillow. Every landmark sits on the same spot on the hill of whichever base the city gets.
