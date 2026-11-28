# Binary assets not in this GitHub repo

The GitHub connector used to publish this repo can only push text files, so these
binaries live only in the local working copy (`/workspace/grand-macau-sic-bo` on the box).
Upload them manually (GitHub web "Add file → Upload files") before importing elsewhere.

Required at runtime:

| Path | What |
| --- | --- |
| `public/hdr/casino_studio_2k.hdr` | 2K studio HDR environment (falls back to RoomEnvironment if missing) |
| `public/sounds/shaker_loop.wav` | shaker rattle loop (gain follows plate vibration) |
| `public/sounds/shaker_loop_alt.wav` | alternate rattle loop |
| `public/sounds/dice_hit_1.wav` … `dice_hit_4.wav` | dice↔dice clacks |
| `public/sounds/plate_thud_1.wav` … `plate_thud_3.wav` | dice landing on the felt pad |
| `public/sounds/dice_roll_short.wav` | one roll-out when the motor stops |

Missing WAVs fail silently (that sound is just mute). Glass ticks, chip clicks and the
win chime are synthesized and need no files.

Not needed any more (removed in the fix commit; delete them from GitHub if present):
`src/audio/sampleSlicer.ts`, `src/audio/sampleSlicer.test.ts`, and the three raw
`public/assets/aistudio/*.mp3` downloads. `public/assets/aistudio/image_754b4b3a.png`
is an unused AI Studio attachment.
