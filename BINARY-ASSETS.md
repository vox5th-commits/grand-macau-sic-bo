# Binary assets

`public/sounds/*.wav` and `public/hdr/casino_studio_2k.hdr` are committed **as text**:
`assets-b64/bundle.tar.gz.b64.NNN` (gzip'd tar, base64, split) + `assets-b64/manifest.json` (SHA-256 of every file).

- Rebuild the real files (verified): `node scripts/assets.mjs restore` (the solo build and the Pages workflow do this automatically).
- After changing a sound or the HDR: `node scripts/assets.mjs pack`, then commit `assets-b64/`.

Missing WAVs fail silently (that sound is just mute); a missing HDR falls back to the built-in RoomEnvironment.
