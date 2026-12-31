# Avatar art

Profile avatars come from Google Flow (Nano Banana 3, 1:1), in the Kora icon project. Each sheet is a 3x3 grid of animal travellers, each centred in a pastel circle on white, prompted with the koala app icon (and then the first sheet) as the style reference.

`uv run --with pillow python -I build_avatars.py ../../assets/avatars ../../src/constants/avatar-art.ts sheet-a.jpg sheet-b.jpg sheet-c.jpg`

writes one 192px round WebP per animal and the manifest. When you add an avatar, add its id to `AVATARS` in `services/api/src/accounts.rs` too; a test checks the two lists match.
