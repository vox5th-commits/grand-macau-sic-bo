/**
 * Casino audio engine (Web Audio only — no HTMLAudioElement).
 *
 * Samples are short, pre-trimmed mono WAVs in /public/sounds (cut offline from the
 * user's downloaded dice recordings: no leading silence, no ID3/album-art, no MP3
 * encoder delay). They are fetched at startup, decoded into AudioBuffers on the first
 * user gesture (iOS Safari unlock), and played with sample-accurate timing.
 *
 * - Shaker bed: a seamless loop whose gain follows the live plate vibration intensity
 *   (setShakeIntensity), faded in/out by startMotor/stopMotor.
 * - Collisions: short one-shots (dice↔dice clack, dice↔pad thud, synthesized glass tick)
 *   with random pitch, gain by impact speed and per-category throttling.
 * - Settle: one short roll when the dice come to rest.
 * - Chip clicks, win chime: synthesized (no suitable samples).
 */

import type { CollisionKind } from '../three/shakerPhysics';

// Works under any Vite `base` (e.g. GitHub Pages /grand-macau-sic-bo/).
const BASE = import.meta.env?.BASE_URL ?? '/';
const u = (name: string) => `${BASE}sounds/${name}`;

const SAMPLE_URLS = {
  shakeLoopA: u('shaker_loop.wav'),
  shakeLoopB: u('shaker_loop_alt.wav'),
  hit1: u('dice_hit_1.wav'),
  hit2: u('dice_hit_2.wav'),
  hit3: u('dice_hit_3.wav'),
  hit4: u('dice_hit_4.wav'),
  thud1: u('plate_thud_1.wav'),
  thud2: u('plate_thud_2.wav'),
  thud3: u('plate_thud_3.wav'),
  settleRoll: u('dice_roll_short.wav'),
} as const;

type SampleKey = keyof typeof SAMPLE_URLS;

const SHAKE_LOOP_KEYS: SampleKey[] = ['shakeLoopA', 'shakeLoopB'];
const DICE_HIT_KEYS: SampleKey[] = ['hit1', 'hit2', 'hit3', 'hit4'];
const PLATE_THUD_KEYS: SampleKey[] = ['thud1', 'thud2', 'thud3'];

/** Peak gain of the shaker loop at full plate intensity. */
const SHAKE_LOOP_MAX_GAIN = 0.55;
/** Floor so the bed never fully drops out while the motor is nominally on. */
const SHAKE_LOOP_MIN_GAIN = 0.06;

/** Max simultaneous one-shot voices (hits + settle). The shake loop is separate. */
const MAX_VOICES = 6;

export class CasinoAudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private muted = false;
  private disposed = false;

  private lastClackTime = 0;
  private lastGlassTime = 0;
  private lastPlateTime = 0;
  private lastSettleTime = 0;
  private loopIdx = -1;
  private activeVoices = 0;

  private motorWanted = false;
  private shakeIntensity = 1;
  private shakeSource: AudioBufferSourceNode | null = null;
  private shakeGain: GainNode | null = null;

  private rawFetchPromise: Promise<void> | null = null;
  private rawBuffers: Partial<Record<SampleKey, ArrayBuffer>> = {};
  private decodePromise: Promise<void> | null = null;
  private buffers: Partial<Record<SampleKey, AudioBuffer>> = {};

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
    if (muted) this.stopMotor();
  }

  /** Fetch the (small) WAV bytes early so decoding can start right at the first tap. */
  public preload(): void {
    if (this.disposed || this.rawFetchPromise) return;
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    this.rawFetchPromise = Promise.all(
      (Object.entries(SAMPLE_URLS) as [SampleKey, string][]).map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (res.ok) this.rawBuffers[key] = await res.arrayBuffer();
        } catch {
          // Missing sample: that sound simply stays silent / falls back to synthesis.
        }
      }),
    ).then(() => undefined);
  }

  /** Backwards-compatible alias used by App.tsx. */
  public preloadRaw(): void {
    this.preload();
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || this.disposed || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      // iOS 17+: play through the ringer/silent switch like a game, not like a notification.
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      try {
        if (nav.audioSession) nav.audioSession.type = 'playback';
      } catch {
        // ignore
      }
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 8;
      comp.ratio.value = 4;
      comp.attack.value = 0.002;
      comp.release.value = 0.12;
      this.master = this.ctx.createGain();
      this.master.gain.value = 1;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /** Call from any user gesture (tap/click/key). Creates/resumes the context and decodes samples. */
  public unlock(): void {
    this.preload();
    const ctx = this.ensureContext();
    if (!ctx) return;
    // iOS needs a sound started inside the gesture to fully unlock output.
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }
    void this.ensureDecoded(ctx);
  }

  private ensureDecoded(ctx: AudioContext): Promise<void> {
    if (this.decodePromise) return this.decodePromise;
    this.preload();
    this.decodePromise = (async () => {
      await this.rawFetchPromise;
      await Promise.all(
        (Object.keys(this.rawBuffers) as SampleKey[]).map(async (key) => {
          const raw = this.rawBuffers[key];
          if (!raw || this.disposed) return;
          try {
            // slice(): decodeAudioData detaches its input buffer.
            this.buffers[key] = await ctx.decodeAudioData(raw.slice(0));
          } catch {
            // Undecodable sample: stays silent.
          }
        }),
      );
      if (this.motorWanted && !this.shakeSource && !this.disposed) {
        this.beginLoopNode(ctx);
      }
    })();
    return this.decodePromise;
  }

  private pick(keys: SampleKey[]): AudioBuffer | null {
    const avail = keys.map((k) => this.buffers[k]).filter((b): b is AudioBuffer => Boolean(b));
    if (avail.length === 0) return null;
    return avail[Math.floor(Math.random() * avail.length)];
  }

  /** AudioContext currentTime, or 0 if the context is not running. */
  public currentTime(): number {
    return this.ctx?.currentTime ?? 0;
  }

  public playCollision(kind: CollisionKind, impact: number, when?: number): void {
    if (kind === 'die-die') this.playDiceHitDice(impact, when);
    else if (kind === 'die-plate') this.playDiceHitPlate(impact, when);
    else this.playDiceHitGlass(impact, when);
  }

  private playOneShot(
    ctx: AudioContext,
    buffer: AudioBuffer,
    gainVal: number,
    rate: number,
    filter?: { type: BiquadFilterType; frequency: number },
    when?: number,
  ): void {
    if (!this.master) return;
    if (this.activeVoices >= MAX_VOICES) return;
    const t = when ?? ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = gainVal;
    if (filter) {
      const f = ctx.createBiquadFilter();
      f.type = filter.type;
      f.frequency.value = filter.frequency;
      src.connect(f);
      f.connect(gain);
    } else {
      src.connect(gain);
    }
    gain.connect(this.master);
    this.activeVoices += 1;
    src.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
    src.start(t);
  }

  /** Ivory-on-ivory clack (dice↔dice). impactSpeed in world units/s. */
  public playDiceHitDice(impactSpeed: number, when?: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.ensureDecoded(ctx);
    const t = when ?? ctx.currentTime;
    if (impactSpeed < 0.55) return;
    if (t - this.lastClackTime < 0.012) return;
    if (this.activeVoices >= MAX_VOICES) return;
    const buf = this.pick(DICE_HIT_KEYS);
    if (!buf) return;
    this.lastClackTime = t;
    const g = Math.min(0.6, Math.max(0.06, (impactSpeed - 0.4) / 7));
    const rate = 0.88 + Math.min(0.18, impactSpeed / 40) + Math.random() * 0.12;
    this.playOneShot(ctx, buf, g, rate, undefined, t);
  }

  /** Die landing on the felt shaker pad. */
  public playDiceHitPlate(impactSpeed: number, when?: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.ensureDecoded(ctx);
    const t = when ?? ctx.currentTime;
    if (impactSpeed < 0.65) return;
    if (t - this.lastPlateTime < 0.012) return;
    if (this.activeVoices >= MAX_VOICES) return;
    const buf = this.pick(PLATE_THUD_KEYS);
    if (!buf) return;
    this.lastPlateTime = t;
    const g = Math.min(0.55, Math.max(0.05, (impactSpeed - 0.5) / 8));
    const rate = 0.86 + Math.min(0.2, impactSpeed / 35) + Math.random() * 0.12;
    this.playOneShot(ctx, buf, g, rate, { type: 'lowpass', frequency: 4200 }, t);
  }

  /**
   * Soft glass glance. Real contacts only (server-filtered); kept quieter than pad/dice
   * so a grazing bounce against the dome is a muted tick, not a bright ping.
   */
  public playDiceHitGlass(impactSpeed: number, when?: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;
    const t = when ?? ctx.currentTime;
    if (impactSpeed < 1.6) return;
    if (t - this.lastGlassTime < 0.012) return;
    if (this.activeVoices >= MAX_VOICES) return;
    this.lastGlassTime = t;
    this.activeVoices += 1;

    // 2.0 → ~0.014, 5 → ~0.038, hard slam capped at 0.07 — much softer than the old 0.16 ping.
    const g = Math.min(0.07, Math.max(0.01, (impactSpeed - 1.6) / 90));
    const j = 0.94 + Math.random() * 0.1;
    const base = 2100 - Math.min(350, impactSpeed * 22);
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc2.type = 'triangle';
    osc.frequency.setValueAtTime(base * j, t);
    osc2.frequency.setValueAtTime(base * 1.55 * j, t);
    g2.gain.value = 0.22;
    lp.type = 'lowpass';
    lp.frequency.value = 2800;
    gain.gain.setValueAtTime(g, t);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.05);
    osc.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(gain);
    gain.connect(this.master);
    osc.start(t);
    osc2.start(t);
    osc.stop(t + 0.06);
    osc2.stop(t + 0.06);
    osc.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
  }

  /** One short roll when the dice come to rest (call once per round). */
  public playSettleRoll(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    void this.ensureDecoded(ctx);
    const now = ctx.currentTime;
    if (now - this.lastSettleTime < 1.0) return;
    const buf = this.buffers.settleRoll;
    if (!buf) return;
    this.lastSettleTime = now;
    this.playOneShot(ctx, buf, 0.32, 0.97 + Math.random() * 0.06, { type: 'lowpass', frequency: 5000 });
  }

  /**
   * Live shake intensity 0..1 (derived from the plate vibration amplitude).
   * Smoothly drives the loop gain so the rattle swells and dies with the actual motion.
   */
  public setShakeIntensity(intensity: number): void {
    this.shakeIntensity = Math.max(0, Math.min(1, intensity));
    if (this.ctx && this.shakeGain) {
      this.shakeGain.gain.setTargetAtTime(this.loopGainFor(this.shakeIntensity), this.ctx.currentTime, 0.04);
    }
  }

  private loopGainFor(intensity: number): number {
    return SHAKE_LOOP_MIN_GAIN + (SHAKE_LOOP_MAX_GAIN - SHAKE_LOOP_MIN_GAIN) * intensity;
  }

  private beginLoopNode(ctx: AudioContext): void {
    if (!this.master) return;
    this.loopIdx = (this.loopIdx + 1) % SHAKE_LOOP_KEYS.length;
    const buf = this.buffers[SHAKE_LOOP_KEYS[this.loopIdx]] ?? this.pick(SHAKE_LOOP_KEYS);
    if (!buf) return;
    this.stopLoopNode(ctx);

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = 0.97 + Math.random() * 0.06;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(this.loopGainFor(this.shakeIntensity), now + 0.06);
    src.connect(gain);
    gain.connect(this.master);
    src.start(now, Math.random() * Math.max(0, buf.duration - 0.2));
    this.shakeSource = src;
    this.shakeGain = gain;
  }

  private stopLoopNode(ctx: AudioContext): void {
    const src = this.shakeSource;
    const gain = this.shakeGain;
    this.shakeSource = null;
    this.shakeGain = null;
    if (!src || !gain) return;
    const now = ctx.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
      src.stop(now + 0.17);
    } catch {
      // already stopped
    }
  }

  /** Shake started (local press or remote phase change). */
  public startMotor(): void {
    this.motorWanted = true;
    this.shakeIntensity = 1;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.shakeSource) return;
    void this.ensureDecoded(ctx).then(() => {
      if (this.motorWanted && !this.shakeSource && this.ctx) this.beginLoopNode(this.ctx);
    });
  }

  /** Shake ended (settling began). 150 ms fade-out. */
  public stopMotor(): void {
    this.motorWanted = false;
    if (this.ctx) this.stopLoopNode(this.ctx);
  }

  /** Clay casino chip placement click */
  public playChipClick(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;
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
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  /** Warm Macau win chime */
  public playWinChime(bigWin = false): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;
    const master = this.master;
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
      gain.connect(master);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.stopMotor();
    this.buffers = {};
    this.rawBuffers = {};
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.master = null;
    }
  }
}
