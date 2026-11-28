export interface SliceRange {
  startSample: number;
  endSample: number;
}

export interface TrimPcmOptions {
  threshold?: number;
  preRollSec?: number;
  tailSec?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  normalizePeak?: number;
  loopCrossfadeSec?: number;
}

/**
 * Finds the tight active sample range within [startSec, endSec], trimming dead silence
 * before the first transient and after the final active sample.
 */
export function findSliceSampleRange(
  monoOrFirstChannel: Float32Array,
  sampleRate: number,
  startSec: number,
  endSec: number,
  threshold = 0.022,
  preRollSec = 0.002,
  tailSec = 0.025,
): SliceRange {
  const total = monoOrFirstChannel.length;
  const searchStart = Math.max(0, Math.floor(startSec * sampleRate));
  const searchEnd = Math.min(total, Math.ceil(endSec * sampleRate));

  if (searchEnd <= searchStart) {
    return { startSample: searchStart, endSample: searchStart };
  }

  let firstActive = -1;
  let lastActive = -1;

  for (let i = searchStart; i < searchEnd; i++) {
    if (Math.abs(monoOrFirstChannel[i]) >= threshold) {
      firstActive = i;
      break;
    }
  }

  if (firstActive === -1) {
    return { startSample: searchStart, endSample: searchEnd };
  }

  for (let i = searchEnd - 1; i >= firstActive; i--) {
    if (Math.abs(monoOrFirstChannel[i]) >= threshold) {
      lastActive = i;
      break;
    }
  }

  const preRollSamples = Math.round(preRollSec * sampleRate);
  const tailSamples = Math.round(tailSec * sampleRate);

  const startSample = Math.max(searchStart, firstActive - preRollSamples);
  const endSample = Math.min(searchEnd, Math.max(startSample + 1, lastActive + 1 + tailSamples));

  return { startSample, endSample };
}

/**
 * Computes the peak amplitude across all channels within [startSample, endSample).
 */
function measurePeak(channels: Float32Array[], startSample: number, endSample: number): number {
  let peak = 0;
  for (const ch of channels) {
    const end = Math.min(endSample, ch.length);
    for (let i = startSample; i < end; i++) {
      const abs = Math.abs(ch[i]);
      if (abs > peak) peak = abs;
    }
  }
  return peak;
}

/**
 * Extracts, trims, normalizes, and applies click-free fade-in / fade-out (and optional loop
 * crossfading) to a multichannel PCM segment.
 */
export function extractTrimmedPcm(
  channels: Float32Array[],
  sampleRate: number,
  startSec: number,
  endSec: number,
  options: TrimPcmOptions = {},
): Float32Array[] {
  if (channels.length === 0) return [];

  const {
    threshold = 0.022,
    preRollSec = 0.002,
    tailSec = 0.025,
    fadeInSec = 0.0025,
    fadeOutSec = 0.015,
    normalizePeak = 0.88,
    loopCrossfadeSec = 0,
  } = options;

  // Build peak envelope across channels by scanning channel 0 (or max across channels via helper)
  const monoEnvelope = new Float32Array(channels[0].length);
  for (let i = 0; i < monoEnvelope.length; i++) {
    let m = 0;
    for (const ch of channels) {
      if (i < ch.length) {
        const a = Math.abs(ch[i]);
        if (a > m) m = a;
      }
    }
    monoEnvelope[i] = m;
  }

  const range = findSliceSampleRange(
    monoEnvelope,
    sampleRate,
    startSec,
    endSec,
    threshold,
    preRollSec,
    tailSec,
  );
  const len = Math.max(1, range.endSample - range.startSample);

  const peak = measurePeak(channels, range.startSample, range.endSample);
  const gainScale = peak > 1e-4 && normalizePeak > 0 ? Math.min(3.0, normalizePeak / peak) : 1;

  const outChannels = channels.map((ch) => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const srcIdx = range.startSample + i;
      out[i] = srcIdx < ch.length ? Math.max(-0.98, Math.min(0.98, ch[srcIdx] * gainScale)) : 0;
    }
    return out;
  });

  if (loopCrossfadeSec > 0) {
    const xfadeSamples = Math.min(Math.floor(len / 3), Math.round(loopCrossfadeSec * sampleRate));
    if (xfadeSamples > 4) {
      // Fold the first xfadeSamples smoothly into the tail and trim length by xfadeSamples
      // so wrapping from out[trimmedLen - 1] -> out[0] is continuous.
      const trimmedLen = len - xfadeSamples;
      return outChannels.map((ch) => {
        const looped = new Float32Array(trimmedLen);
        for (let i = 0; i < trimmedLen; i++) {
          looped[i] = ch[i];
        }
        for (let i = 0; i < xfadeSamples; i++) {
          const t = i / xfadeSamples;
          const tailSample = ch[trimmedLen + i];
          const headSample = ch[i];
          // Smooth equal-power-ish blend at the start of the loop
          looped[i] = headSample * t + tailSample * (1 - t);
        }
        return looped;
      });
    }
  }

  const fadeInSamples = Math.min(Math.floor(len / 3), Math.round(fadeInSec * sampleRate));
  const fadeOutSamples = Math.min(Math.floor(len / 3), Math.round(fadeOutSec * sampleRate));

  for (const ch of outChannels) {
    for (let i = 0; i < fadeInSamples; i++) {
      ch[i] *= i / fadeInSamples;
    }
    for (let i = 0; i < fadeOutSamples; i++) {
      const idx = len - 1 - i;
      ch[idx] *= i / fadeOutSamples;
    }
  }

  return outChannels;
}
