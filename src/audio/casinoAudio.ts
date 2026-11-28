import { extractTrimmedPcm } from './sampleSlicer';

const SAMPLE_PATHS = {
  glass: '/assets/aistudio/dice-in-a-glass-cowardly-thrown_9c502c15.mp3',
  shake: '/assets/aistudio/shake-and-roll-dice_ccf3183f.mp3',
  roll: '/assets/aistudio/dice-roll-sound-2_b85472bd.mp3',
} as const;

type SampleKey = keyof typeof SAMPLE_PATHS;

interface SampleClipSpec {
  source: SampleKey;
  startSec: number;
  endSec: number;
  threshold?: number;
  normalizePeak?: number;
  loopCrossfadeSec?: number;
}

const SHAKE_LOOP_SPECS: SampleClipSpec[] = [
  { source: 'glass', startSec: 3.77, endSec: 5.93, normalizePeak: 0.74, loopCrossfadeSec: 0.085 },
  { source: 'glass', startSec: 16.08, endSec: 17.82, normalizePeak: 0.74, loopCrossfadeSec: 0.085 },
  { source: 'shake', startSec: 2.14, endSec: 4.3, normalizePeak: 0.72, loopCrossfadeSec: 0.085 },
  { source: 'shake', startSec: 10.66, endSec: 12.4, normalizePeak: 0.72, loopCrossfadeSec: 0.085 },
];

const DICE_HIT_SPECS: SampleClipSpec[] = [
  { source: 'glass', startSec: 22.2, endSec: 22.43, normalizePeak: 0.86 },
  { source: 'shake', startSec: 6.27, endSec: 6.64, normalizePeak: 0.86 },
  { source: 'shake', startSec: 8.45, endSec: 8.68, normalizePeak: 0.86 },
  { source: 'shake', startSec: 14.77, endSec: 15.03, normalizePeak: 0.82 },
];

const GLASS_HIT_SPECS: SampleClipSpec[] = [
  { source: 'glass', startSec: 0.47, endSec: 0.88, normalizePeak: 0.86 },
  { source: 'glass', startSec: 9.11, endSec: 9.48, normalizePeak: 0.86 },
  { source: 'glass', startSec: 12.6, endSec: 12.82, normalizePeak: 0.86 },
  { source: 'glass', startSec: 21.47, endSec: 21.73, normalizePeak: 0.78 },
];

const PLATE_ROLL_SPECS: SampleClipSpec[] = [
  { source: 'roll', startSec: 0.03, endSec: 0.38, normalizePeak: 0.88 },
  { source: 'shake', startSec: 0.05, endSec: 0.45, normalizePeak: 0.82 },
];

const PLATE_SOFT_TAP_SPEC: SampleClipSpec = {
  source: 'roll',
  startSec: 0.63,
  endSec: 0.75,
  threshold: 0.012,
  normalizePeak: 0.75,
};

export class CasinoAudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private disposed = false;

  private lastClackTime = 0;
  private lastGlassTime = 0;
  private lastPlateTime = 0;
  private lastShakeLoopIdx = -1;

  private motorWanted = false;
  private shakeSource: AudioBufferSourceNode | null = null;
  private shakeGain: GainNode | null = null;

  private rawFetchPromise: Promise<Partial<Record<SampleKey, ArrayBuffer>>> | null = null;
  private rawBuffers: Partial<Record<SampleKey, ArrayBuffer>> | null = null;
  private decodePromise: Promise<void> | null = null;
  private decodedReady = false;

  private shakeLoopBuffers: AudioBuffer[] = [];
  private diceHitBuffers: AudioBuffer[] = [];
  private glassHitBuffers: AudioBuffer[] = [];
  private plateRollBuffers: AudioBuffer[] = [];
  private plateSoftTapBuffer: AudioBuffer | null = null;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopMotor();
    }
  }

  /**
   * Pre-fetches the raw MP3 sample bytes so they are cached in memory before the
   * user's first gesture creates or unlocks the Web AudioContext.
   */
  public preloadRaw(): void {
    if (this.disposed || typeof window === 'undefined' || typeof fetch !== 'function') return;
    if (this.rawFetchPromise) return;

    this.rawFetchPromise = Promise.all(
      (Object.entries(SAMPLE_PATHS) as [SampleKey, string][]).map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return [key, undefined] as const;
          const buf = await res.arrayBuffer();
          return [key, buf] as const;
        } catch {
          return [key, undefined] as const;
        }
      }),
    ).then((entries) => {
      const out: Partial<Record<SampleKey, ArrayBuffer>> = {};
      for (const [k, v] of entries) {
        if (v) out[k] = v;
      }
      this.rawBuffers = out;
      return out;
    });
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || this.disposed) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public unlock(): void {
    this.preloadRaw();
    const ctx = this.ensureContext();
    if (ctx) {
      void this.ensureDecoded(ctx);
    }
  }

  private createBufferFromPcm(
    ctx: AudioContext,
    channels: Float32Array[],
    sampleRate: number,
  ): AudioBuffer {
    const length = channels[0]?.length ?? 1;
    const out = ctx.createBuffer(channels.length, length, sampleRate);
    for (let c = 0; c < channels.length; c++) {
      const copy = new Float32Array(channels[c].length);
      copy.set(channels[c]);
      out.copyToChannel(copy, c);
    }
    return out;
  }

  private sliceBuffer(
    ctx: AudioContext,
    sourceBuffer: AudioBuffer,
    spec: SampleClipSpec,
  ): AudioBuffer {
    const channels: Float32Array[] = [];
    for (let c = 0; c < sourceBuffer.numberOfChannels; c++) {
      channels.push(sourceBuffer.getChannelData(c));
    }
    const pcm = extractTrimmedPcm(channels, sourceBuffer.sampleRate, spec.startSec, spec.endSec, {
      threshold: spec.threshold ?? 0.022,
      normalizePeak: spec.normalizePeak ?? 0.85,
      loopCrossfadeSec: spec.loopCrossfadeSec ?? 0,
    });
    return this.createBufferFromPcm(ctx, pcm, sourceBuffer.sampleRate);
  }

  private async ensureDecoded(ctx: AudioContext): Promise<void> {
    if (this.decodedReady || this.disposed) return;
    if (this.decodePromise) return this.decodePromise;

    this.preloadRaw();

    this.decodePromise = (async () => {
      try {
        const rawMap = this.rawBuffers ?? (await this.rawFetchPromise) ?? {};
        const decodedMap: Partial<Record<SampleKey, AudioBuffer>> = {};

        await Promise.all(
          (Object.entries(rawMap) as [SampleKey, ArrayBuffer | undefined][]).map(
            async ([key, raw]) => {
              if (!raw || this.disposed) return;
              try {
                // Clone ArrayBuffer because decodeAudioData detaches its input buffer
                decodedMap[key] = await ctx.decodeAudioData(raw.slice(0));
              } catch {
                // Ignore corrupt/unsupported decode failure gracefully
              }
            },
          ),
        );

        if (this.disposed) return;

        const buildClips = (specs: SampleClipSpec[]): AudioBuffer[] => {
          const list: AudioBuffer[] = [];
          for (const spec of specs) {
            const src = decodedMap[spec.source];
            if (src) {
              list.push(this.sliceBuffer(ctx, src, spec));
            }
          }
          return list;
        };

        this.shakeLoopBuffers = buildClips(SHAKE_LOOP_SPECS);
        this.diceHitBuffers = buildClips(DICE_HIT_SPECS);
        this.glassHitBuffers = buildClips(GLASS_HIT_SPECS);
        this.plateRollBuffers = buildClips(PLATE_ROLL_SPECS);

        const softSrc = decodedMap[PLATE_SOFT_TAP_SPEC.source];
        if (softSrc) {
          this.plateSoftTapBuffer = this.sliceBuffer(ctx, softSrc, PLATE_SOFT_TAP_SPEC);
        }

        this.decodedReady = true;

        // If user started holding SHAKE DICE while buffers were still decoding, start loop now
        if (this.motorWanted && !this.muted && !this.shakeSource) {
          this.beginLoopNode(ctx);
        }
      } catch {
        this.decodePromise = null;
      }
    })();

    return this.decodePromise;
  }

  private pickRandom<T>(items: T[]): T | null {
    if (items.length === 0) return null;
    return items[Math.floor(Math.random() * items.length)] ?? null;
  }

  private playBufferOneShot(
    ctx: AudioContext,
    buffer: AudioBuffer,
    gainVal: number,
    playbackRate: number,
    filterConfig?: { type: BiquadFilterType; frequency: number },
  ): void {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.setValueAtTime(playbackRate, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainVal, now);

    if (filterConfig) {
      const filter = ctx.createBiquadFilter();
      filter.type = filterConfig.type;
      filter.frequency.setValueAtTime(filterConfig.frequency, now);
      src.connect(filter);
      filter.connect(gain);
    } else {
      src.connect(gain);
    }

    gain.connect(ctx.destination);
    src.start(now);
  }

  /** Ivory-on-ivory crisp dice collision */
  public playDiceHitDice(impactSpeed: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.ensureDecoded(ctx);

    const now = ctx.currentTime;
    if (now - this.lastClackTime < 0.042 || impactSpeed < 1.2) return;
    const buf = this.pickRandom(this.diceHitBuffers);
    if (!buf) return;

    this.lastClackTime = now;
    const gainVal = Math.min(0.52, Math.max(0.08, (impactSpeed - 0.9) / 14));
    const rate = 0.94 + Math.random() * 0.14;
    this.playBufferOneShot(ctx, buf, gainVal, rate);
  }

  /** Dice landing & rolling on the cushioned casino shaker pad */
  public playDiceHitPlate(impactSpeed: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.ensureDecoded(ctx);

    const now = ctx.currentTime;
    const isSoftTap = impactSpeed < 2.6 && this.plateSoftTapBuffer !== null;
    const minInterval = isSoftTap ? 0.05 : 0.095;
    if (now - this.lastPlateTime < minInterval || impactSpeed < 1.05) return;

    const buf = isSoftTap
      ? this.plateSoftTapBuffer
      : this.pickRandom(this.plateRollBuffers) ?? this.plateSoftTapBuffer;
    if (!buf) return;

    this.lastPlateTime = now;
    const gainVal = isSoftTap
      ? Math.min(0.32, Math.max(0.08, impactSpeed / 9))
      : Math.min(0.58, Math.max(0.12, (impactSpeed - 0.8) / 13));
    const rate = 0.95 + Math.random() * 0.11;

    this.playBufferOneShot(ctx, buf, gainVal, rate, {
      type: 'lowpass',
      frequency: 3600,
    });
  }

  /** Dice ricocheting off the borosilicate glass dome */
  public playDiceHitGlass(impactSpeed: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.ensureDecoded(ctx);

    const now = ctx.currentTime;
    if (now - this.lastGlassTime < 0.045 || impactSpeed < 1.4) return;
    const buf = this.pickRandom(this.glassHitBuffers);
    if (!buf) return;

    this.lastGlassTime = now;
    const gainVal = Math.min(0.45, Math.max(0.07, (impactSpeed - 1.1) / 16));
    const rate = 0.95 + Math.random() * 0.12;

    this.playBufferOneShot(ctx, buf, gainVal, rate, {
      type: 'highpass',
      frequency: 260,
    });
  }

  private beginLoopNode(ctx: AudioContext): void {
    if (this.shakeLoopBuffers.length === 0) return;
    this.stopActiveLoopNode(ctx);

    // Rotate through real glass & shaker rattle loops so every shake feels organic
    this.lastShakeLoopIdx = (this.lastShakeLoopIdx + 1) % this.shakeLoopBuffers.length;
    const buf = this.shakeLoopBuffers[this.lastShakeLoopIdx];
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.setValueAtTime(0.97 + Math.random() * 0.06, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.48, now + 0.065);

    src.connect(gain);
    gain.connect(ctx.destination);

    // Start at a slight random offset within the loop for natural variety
    const startOffset = Math.random() * Math.max(0, buf.duration - 0.25);
    src.start(now, startOffset);

    this.shakeSource = src;
    this.shakeGain = gain;
  }

  private stopActiveLoopNode(ctx: AudioContext): void {
    if (!this.shakeSource || !this.shakeGain) return;
    const now = ctx.currentTime;
    const src = this.shakeSource;
    const gain = this.shakeGain;
    this.shakeSource = null;
    this.shakeGain = null;

    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.14);
      src.stop(now + 0.16);
    } catch {
      // Ignore already stopped source
    }
  }

  /** Continuous real sampled dice-in-glass rattling while holding SHAKE DICE */
  public startMotor(): void {
    this.motorWanted = true;
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (!this.decodedReady) {
      void this.ensureDecoded(ctx);
      return;
    }
    this.beginLoopNode(ctx);
  }

  public stopMotor(): void {
    this.motorWanted = false;
    if (!this.ctx) return;
    this.stopActiveLoopNode(this.ctx);
  }

  /** Clay casino chip placement click */
  public playChipClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const base = 1850 + Math.random() * 260;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(750, now + 0.025);

    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  /** Warm Macau win chime */
  public playWinChime(bigWin = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = bigWin ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 659.25, 783.99];

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.075;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.42);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.stopMotor();
    this.shakeLoopBuffers = [];
    this.diceHitBuffers = [];
    this.glassHitBuffers = [];
    this.plateRollBuffers = [];
    this.plateSoftTapBuffer = null;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
