# Grand Macau Sic Bo

Real-time 3D Sic Bo (Dai Sai): cannon-es dice physics inside a glass shaker dome, full Macau betting layout,
WebAudio sound engine. One codebase, two builds:

| Build | Command | What it is |
| --- | --- | --- |
| **Multiplayer** (default) | `bun run build` → `bun run start` | Node server (`server.ts`) owns the physics; up to 8 seats per room over WebSocket (`/ws`). |
| **Solo** (serverless) | `bun run build:solo` | Static site. The *same* `SicBoRoom` (physics, flat-settle, `readDiceTopFace`, payouts) runs in the browser with one seat; balance saved in `localStorage` (reset button in the header). No WebSocket. |

The switch is the Vite mode: `vite build --mode solo` defines `__SOLO__ = true` (see `vite.config.ts`, `src/App.tsx`,
`src/game/soloSession.ts`, `src/hooks/useSicBoSolo.ts`).

## Develop

```
bun install
bun run dev          # multiplayer dev server (tsx server.ts)
bun run dev:solo     # solo UI only (vite --mode solo)
bun run test         # rules, room, physics, solo session
```

Add `?gfx=low` / `?gfx=high` to the URL to force the graphics tier.

## Binary assets

`public/sounds/*.wav` and `public/hdr/casino_studio_2k.hdr` are stored as a text bundle in `assets-b64/`
(gzip'd tar → base64). `node scripts/assets.mjs restore` rebuilds and verifies them (SHA-256); the solo build and
the Pages workflow run it automatically. After changing a sound/HDR: `node scripts/assets.mjs pack`.

## GitHub Pages (solo)

`.github/workflows/pages.yml` builds `--mode solo` with base `/grand-macau-sic-bo/` and deploys it.
Enable once: **Settings → Pages → Source: GitHub Actions** (the repo must be public on the free plan).
URL: `https://<owner>.github.io/grand-macau-sic-bo/`

Hosting the solo build under another path (e.g. next to the multiplayer server at `/solo/`):
`bun run build:solo:box` (writes `dist/solo`, base `/solo/`; rebuild it after every `bun run build`).
