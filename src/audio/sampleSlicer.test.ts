import test from 'node:test';
import assert from 'node:assert/strict';
import { findSliceSampleRange, extractTrimmedPcm } from './sampleSlicer.ts';

test('findSliceSampleRange trims leading and trailing silence accurately', () => {
  const sr = 1000;
  const data = new Float32Array(2000);
  // Leading silence from 0..499, impulse burst from 500..799, trailing silence from 800..1999
  for (let i = 500; i < 800; i++) {
    data[i] = 0.5;
  }

  const range = findSliceSampleRange(data, sr, 0.2, 1.5, 0.05, 0.005, 0.02);
  assert.equal(range.startSample, 495);
  assert.equal(range.endSample, 820);
});

test('extractTrimmedPcm normalizes peak, applies click-free edge fades, and supports seamless loop crossfade', () => {
  const sr = 1000;
  const ch0 = new Float32Array(1000);
  const ch1 = new Float32Array(1000);
  for (let i = 100; i < 600; i++) {
    ch0[i] = 0.4;
    ch1[i] = -0.4;
  }

  const oneShot = extractTrimmedPcm([ch0, ch1], sr, 0.0, 1.0, {
    threshold: 0.05,
    preRollSec: 0,
    tailSec: 0,
    fadeInSec: 0.01,
    fadeOutSec: 0.01,
    normalizePeak: 0.8,
  });

  assert.equal(oneShot.length, 2);
  assert.equal(oneShot[0].length, 500);
  assert.equal(oneShot[0][0], 0);
  assert.equal(oneShot[0][499], 0);
  // Interior peak should be normalized to ~0.8
  assert.ok(Math.abs(oneShot[0][250] - 0.8) < 1e-4);
  assert.ok(Math.abs(oneShot[1][250] + 0.8) < 1e-4);

  const looped = extractTrimmedPcm([ch0], sr, 0.1, 0.6, {
    threshold: 0.05,
    preRollSec: 0,
    tailSec: 0,
    normalizePeak: 0.6,
    loopCrossfadeSec: 0.05,
  });

  // 500 samples minus 50 crossfade samples = 450 loop length
  assert.equal(looped[0].length, 450);
  // Start of loop blends seamlessly with tail energy (not dropped to zero)
  assert.ok(Math.abs(looped[0][0] - 0.6) < 1e-4);
});
