# Kora identity

The app icon is a cute koala holding a plum passport inside a cream perforated
stamp on citron (#E4EF61), drawn in the same kawaii sticker style as the city
stamps. The art was generated in Google Flow (Nano Banana 3) and the variants are
built from its 2048px source.

`kora-icon.png` is the opaque 1024px app icon. `kora-mark.png` is the 512px
rounded mark used in the header and on the splash. The Android adaptive
foreground (`kora-adaptive.png`) and monochrome glyph (`kora-monochrome.png`)
centre the stamp in the launcher safe zone on a transparent 1024px canvas; the
adaptive background colour in `app.json` matches the citron.

The native splash is static. The application loading screen animates the travel
icons using the native animation driver and stops for Reduce Motion or a screen reader.

`earth.jpg`: NASA Apollo 17 photograph AS17-148-22727 (The Blue Marble), public domain.
Source: https://commons.wikimedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg
Bundled at 640px for offline use. Credit: NASA/Apollo 17 crew.
