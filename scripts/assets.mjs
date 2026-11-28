#!/usr/bin/env node
/**
 * Binary assets (WAV sounds + HDR environment) kept in git as text.
 *
 *   node scripts/assets.mjs pack      public/{sounds,hdr}  ->  assets-b64/bundle.tar.gz.b64.NNN + manifest.json
 *   node scripts/assets.mjs restore   assets-b64/*          ->  public/{sounds,hdr}   (skips files that already match)
 *
 * Why: some tooling (e.g. API-only git clients) can only commit text. The bundle is a gzip'd tar,
 * base64-encoded and split into <=800 KB parts, so CI (GitHub Pages) can rebuild the real binaries.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'assets-b64');
const manifestPath = path.join(outDir, 'manifest.json');
const PART_BYTES = 800 * 1024;
const DIRS = ['sounds', 'hdr'];

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function listAssets() {
  const files = [];
  for (const d of DIRS) {
    const abs = path.join(root, 'public', d);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).sort()) files.push(`${d}/${f}`);
  }
  return files;
}

function pack() {
  const files = listAssets();
  if (files.length === 0) throw new Error('no assets under public/{sounds,hdr}');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sicbo-pack-'));
  const tgz = path.join(tmp, 'bundle.tar.gz');
  execFileSync('tar', ['-czf', tgz, '-C', path.join(root, 'public'), ...files]);
  const b64 = fs.readFileSync(tgz).toString('base64');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  let n = 0;
  for (let i = 0; i < b64.length; i += PART_BYTES) {
    n += 1;
    fs.writeFileSync(path.join(outDir, `bundle.tar.gz.b64.${String(n).padStart(3, '0')}`), b64.slice(i, i + PART_BYTES));
  }
  const manifest = {};
  for (const f of files) manifest[f] = sha(fs.readFileSync(path.join(root, 'public', f)));
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`packed ${files.length} files into ${n} part(s)`);
}

function restore() {
  if (!fs.existsSync(manifestPath)) {
    console.log('assets-b64 not present; nothing to restore');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const missing = Object.entries(manifest).filter(([f, h]) => {
    const p = path.join(root, 'public', f);
    return !fs.existsSync(p) || sha(fs.readFileSync(p)) !== h;
  });
  if (missing.length === 0) {
    console.log('assets: all files present and verified');
    return;
  }
  const parts = fs.readdirSync(outDir).filter((f) => f.startsWith('bundle.tar.gz.b64.')).sort();
  const b64 = parts.map((p) => fs.readFileSync(path.join(outDir, p), 'utf8').trim()).join('');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sicbo-restore-'));
  const tgz = path.join(tmp, 'bundle.tar.gz');
  fs.writeFileSync(tgz, Buffer.from(b64, 'base64'));
  const dest = path.join(root, 'public');
  fs.mkdirSync(dest, { recursive: true });
  execFileSync('tar', ['-xzf', tgz, '-C', dest]);
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [f, h] of Object.entries(manifest)) {
    const p = path.join(dest, f);
    if (!fs.existsSync(p) || sha(fs.readFileSync(p)) !== h) throw new Error(`asset verification failed: ${f}`);
  }
  console.log(`assets: restored ${missing.length} file(s), all verified`);
}

const cmd = process.argv[2];
if (cmd === 'pack') pack();
else if (cmd === 'restore') restore();
else {
  console.error('usage: node scripts/assets.mjs pack|restore');
  process.exit(2);
}
