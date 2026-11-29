import * as CANNON from 'cannon-es';
import { computeNearestFlatQuaternion, readDiceTopFace } from '../game/diceOrientation';
import type { DiceRoll } from '../game/sicboRules';

export const DIE_SIZE = 0.65;
export const DIE_HALF = DIE_SIZE / 2;
/** Rounded-corner radius; scaled from 0.03 at DIE_SIZE 0.52. */
export const DIE_CORNER_RADIUS = 0.0375;
export const DOME_INNER_RADIUS = 2.02;
export const DOME_CYL_HEIGHT = 1.38;
/**
 * Length scale: DIE_SIZE 0.65 world units is a 16 mm casino die,
 * so 1 metre = 0.65 / 0.016 = 40.625 world units.
 * Full Earth gravity would be 9.81 × 40.625 ≈ 398.5 world units / s², but on the table
 * camera the die reads as roughly a 35–40 mm object (~2.4× life size). Using full Earth
 * g made the motion look like fast-forward. Apparent-size gravity is Earth / 2.4.
 * (A global time scale would also slow the 30 Hz pose stream's meaning and stretch
 * the motor in wall-clock time; one clock with a lower g is safer.)
 */
export const DIE_SIZE_METERS = 0.016;
export const WORLD_UNITS_PER_METER = DIE_SIZE / DIE_SIZE_METERS;
export const VISUAL_SIZE_FACTOR = 2.4;
export const GRAVITY = (-9.81 * WORLD_UNITS_PER_METER) / VISUAL_SIZE_FACTOR;

/** Safety timeout after the motor stops. */
export const SETTLE_TIMEOUT = 10;
/** Motor-on time for '바로 굴리기', including the end fade. Press→settle targets ~6–8 s. */
export const QUICK_SHAKE_DURATION = 4.5;
/** How long the main motor eases off at the end of a shake (hold release or quick roll). */
export const MOTOR_FADE_DURATION = 0.6;
/** Starting amplitude of the residual plate ring after the motor cuts. */
export const COAST_START_AMP = 0.5;
/** Time constant (seconds) of that residual ring. */
export const COAST_TAU = 0.75;
/** Starting triangle: centres more than one rotated footprint apart, inside the wall. */
export const INITIAL_DIE_OFFSETS: ReadonlyArray<[number, number, number]> = [
  [-0.78, DIE_HALF + 0.01, 0.42],
  [0.78, DIE_HALF + 0.01, 0.32],
  [0.0, DIE_HALF + 0.01, -0.78],
];

export type ShakerPhase = 'idle' | 'shaking' | 'settling' | 'settled';

export type CollisionKind = 'die-die' | 'die-plate' | 'die-glass';

/** A filtered contact the client can play as a one-shot, in sim order. */
export interface CollisionEvent {
  kind: CollisionKind;
  /** Impact velocity along the contact normal (world units / s). */
  impact: number;
  /** Die index 0..2 that participated (the lower index for die-die). */
  die: number;
  /** The other die index, only for die-die. */
  other?: number;
}

/**
 * Minimum impact (along the normal) before a contact is emitted as an audible event.
 * Thresholds follow world velocities under apparent-size gravity (~2.3× the old -32 unit field).
 */
export const COLLISION_IMPACT_THRESHOLD: Record<CollisionKind, number> = {
  'die-die': 2.0,
  'die-plate': 4.5,
  'die-glass': 9.0,
};

/** Per-die, per-kind cooldown so a single bounce is not sampled every substep. */
export const COLLISION_COOLDOWN = 0.07;

export interface PhysicsCallbacks {
  onDiceHitDice?: (speed: number) => void;
  onDiceHitPlate?: (speed: number) => void;
  onDiceHitGlass?: (speed: number) => void;
  onSettled?: (dice: DiceRoll) => void;
}

const LOCAL_CORNERS: ReadonlyArray<[number, number, number]> = (() => {
  const e = DIE_HALF - DIE_CORNER_RADIUS;
  return [
    [-e, -e, -e],
    [-e, -e, e],
    [-e, e, -e],
    [-e, e, e],
    [e, -e, -e],
    [e, -e, e],
    [e, e, -e],
    [e, e, e],
  ];
})();

interface AlignTarget {
  startQ: [number, number, number, number];
  endQ: [number, number, number, number];
  startPos: [number, number, number];
  endPos: [number, number, number];
}

/** Duration of the final flat-snap (seconds). Short enough to read as the die "seating". */
export const FLAT_ALIGN_DURATION = 0.22;

/** Horizontal half-extent of a flat die's square footprint along world direction `phi`. */
function footprintExtent(yaw: number, phi: number): number {
  const a = phi - yaw;
  return DIE_HALF * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
}

/** Yaw (rotation about world Y) of a die whose quaternion is already flat. */
function flatYaw(q: { x: number; y: number; z: number; w: number }): number {
  // Rotate local +X; if +X is (anti)parallel to world Y use local +Z instead.
  const rot = (vx: number, vy: number, vz: number): [number, number, number] => {
    const { x, y, z, w } = q;
    const ix = w * vx + y * vz - z * vy;
    const iy = w * vy + z * vx - x * vz;
    const iz = w * vz + x * vy - y * vx;
    const iw = -x * vx - y * vy - z * vz;
    return [
      ix * w + iw * -x + iy * -z - iz * -y,
      iy * w + iw * -y + iz * -x - ix * -z,
      iz * w + iw * -z + ix * -y - iy * -x,
    ];
  };
  let v = rot(1, 0, 0);
  if (Math.abs(v[1]) > 0.7) v = rot(0, 0, 1);
  return Math.atan2(v[2], v[0]);
}

/**
 * Final resting layout: every die sits flat on the pad (y = DIE_HALF), square footprints
 * pushed apart so they never interpenetrate, and kept inside the glass wall.
 */
export function resolveRestLayout(
  xz: Array<[number, number]>,
  yaws: number[],
): Array<[number, number]> {
  const out = xz.map(([x, z]) => [x, z] as [number, number]);
  for (let iter = 0; iter < 24; iter++) {
    let moved = false;
    for (let a = 0; a < out.length; a++) {
      for (let b = a + 1; b < out.length; b++) {
        let dx = out[b][0] - out[a][0];
        let dz = out[b][1] - out[a][1];
        let dist = Math.hypot(dx, dz);
        if (dist < 1e-5) {
          dx = Math.cos(a + b);
          dz = Math.sin(a + b);
          dist = 1e-5;
        }
        const phi = Math.atan2(dz, dx);
        const need = footprintExtent(yaws[a], phi) + footprintExtent(yaws[b], phi) + 0.002;
        if (dist < need) {
          const push = (need - dist) / 2;
          const ux = dx / dist;
          const uz = dz / dist;
          out[a][0] -= ux * push;
          out[a][1] -= uz * push;
          out[b][0] += ux * push;
          out[b][1] += uz * push;
          moved = true;
        }
      }
    }
    for (let i = 0; i < out.length; i++) {
      const p = out[i];
      const r = Math.hypot(p[0], p[1]);
      // Radial footprint of this die's square (yaw-aware) must stay inside the glass wall.
      const maxR = DOME_INNER_RADIUS - footprintExtent(yaws[i], Math.atan2(p[1], p[0])) - 0.004;
      if (r > maxR) {
        p[0] *= maxR / r;
        p[1] *= maxR / r;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}

function slerpTuple(
  a: [number, number, number, number],
  b: [number, number, number, number],
  t: number,
): [number, number, number, number] {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    const x = a[0] + t * (bx - a[0]);
    const y = a[1] + t * (by - a[1]);
    const z = a[2] + t * (bz - a[2]);
    const w = a[3] + t * (bw - a[3]);
    const len = Math.hypot(x, y, z, w) || 1;
    return [x / len, y / len, z / len, w / len];
  }
  const theta0 = Math.acos(Math.min(1, Math.max(-1, dot)));
  const theta = theta0 * t;
  const sinTheta = Math.sin(theta);
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;
  return [
    s0 * a[0] + s1 * bx,
    s0 * a[1] + s1 * by,
    s0 * a[2] + s1 * bz,
    s0 * a[3] + s1 * bw,
  ];
}

export class SicBoPhysicsWorld {
  public readonly world: CANNON.World;
  public readonly diceBodies: [CANNON.Body, CANNON.Body, CANNON.Body];
  public readonly plateBody: CANNON.Body;
  public phase: ShakerPhase = 'idle';
  public plateX = 0;
  public plateY = 0;
  public plateZ = 0;

  private shakeElapsed = 0;
  private shakeDuration = 1.9;
  private holdActive = false;
  private settleElapsed = 0;
  private coastAmp = 0;
  private restStableTime = 0;
  private microNudgeCooldown = 0;
  private alignTargets: AlignTarget[] | null = null;
  private alignProgress = 0;
  private callbacks: PhysicsCallbacks;
  /** Smoothed pose-change rates per die (true motion, immune to contact-solver velocity jitter). */
  private restLinRate = [1, 1, 1];
  private restAngRate = [1, 1, 1];
  private prevPose: Array<[number, number, number, number, number, number, number]> | null = null;
  /** True when the most recent settle was forced by SETTLE_TIMEOUT rather than rest. */
  public lastSettleWasTimeout = false;
  private simTime = 0;
  private pendingCollisions: CollisionEvent[] = [];
  private lastCollisionAt: Record<CollisionKind, [number, number, number]> = {
    'die-die': [-Infinity, -Infinity, -Infinity],
    'die-plate': [-Infinity, -Infinity, -Infinity],
    'die-glass': [-Infinity, -Infinity, -Infinity],
  };
  private readonly plateContact: CANNON.ContactMaterial;
  private readonly diceContact: CANNON.ContactMaterial;
  /**
   * Felt-pad restitution: ~0.28 is a typical wool-felt layout, raised 50% to 0.42
   * (user request: bounce consistently, no final slam).
   */
  private static readonly PLATE_RESTITUTION = 0.42;
  /** Cellulose-acetate casino dice clacking against each other. */
  private static readonly DICE_RESTITUTION = 0.40;
  private static readonly PLATE_FRICTION = 0.7;
  private static readonly DICE_FRICTION = 0.28;
  /** Almost no air drag at this scale; friction and inelastic hits do the stopping. */
  private static readonly NORMAL_LIN_DAMP = 0.01;
  private static readonly NORMAL_ANG_DAMP = 0.016;
  /** Applied only late in the settle, just before the flat snap. */
  private static readonly SETTLE_LIN_DAMP = 0.018;
  private static readonly SETTLE_ANG_DAMP = 0.028;
  // Floor containment is positional only (cannon-es already applies felt restitution).
  /** Clamp so a rare solver spike cannot tunnel the 0.65 die in one substep. */
  private static readonly MAX_LINEAR_SPEED = 90;
  private static readonly MAX_ANGULAR_SPEED = 80;
  private static readonly SUBSTEPS = 12;

  private readonly dieMass = 1.0;
  private readonly invMass = 1.0;
  // Uniform cube inertia I = (1/6) * m * L^2
  private readonly invInertia = 6.0 / (1.0 * DIE_SIZE * DIE_SIZE);

  constructor(callbacks: PhysicsCallbacks = {}) {
    this.callbacks = callbacks;

    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, GRAVITY, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    const solver = new CANNON.GSSolver();
    solver.iterations = 24;
    solver.tolerance = 0.0005;
    this.world.solver = solver;
    this.world.allowSleep = false;

    const diceMat = new CANNON.Material('dice');
    const plateMat = new CANNON.Material('plate');

    this.diceContact = new CANNON.ContactMaterial(diceMat, diceMat, {
      friction: SicBoPhysicsWorld.DICE_FRICTION,
      restitution: SicBoPhysicsWorld.DICE_RESTITUTION,
      contactEquationStiffness: 1e7,
      contactEquationRelaxation: 3,
    });
    this.world.addContactMaterial(this.diceContact);

    this.plateContact = new CANNON.ContactMaterial(diceMat, plateMat, {
      friction: SicBoPhysicsWorld.PLATE_FRICTION,
      restitution: SicBoPhysicsWorld.PLATE_RESTITUTION,
      contactEquationStiffness: 1e7,
      contactEquationRelaxation: 3,
    });
    this.world.addContactMaterial(this.plateContact);

    // Vibrating circular shaker plate
    const plateShape = new CANNON.Cylinder(DOME_INNER_RADIUS + 0.3, DOME_INNER_RADIUS + 0.3, 0.5, 24);
    this.plateBody = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: plateMat,
      position: new CANNON.Vec3(0, -0.25, 0),
    });
    this.plateBody.addShape(plateShape);
    this.world.addBody(this.plateBody);

    // Three rigid-body casino dice (collider = DIE_SIZE cube, matches the rounded visual mesh)
    const dieShape = new CANNON.Box(new CANNON.Vec3(DIE_HALF, DIE_HALF, DIE_HALF));
    const bodies: CANNON.Body[] = [];
    for (let i = 0; i < 3; i++) {
      const [ix, iy, iz] = INITIAL_DIE_OFFSETS[i];
      const body = new CANNON.Body({
        mass: this.dieMass,
        material: diceMat,
        position: new CANNON.Vec3(ix, iy, iz),
        linearDamping: SicBoPhysicsWorld.NORMAL_LIN_DAMP,
        angularDamping: SicBoPhysicsWorld.NORMAL_ANG_DAMP,
      });
      body.addShape(dieShape);
      // Initial faces: 1, 2, 3 facing up cleanly for showcase presentation
      if (i === 1) body.quaternion.setFromEuler(-Math.PI / 2, 0.35, 0);
      else if (i === 2) body.quaternion.setFromEuler(0, -0.4, Math.PI / 2);
      else body.quaternion.setFromEuler(0, 0.25, 0);

      body.addEventListener('collide', (event: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
        const impact = Math.abs(event.contact.getImpactVelocityAlongNormal());
        if (event.body === this.plateBody) {
          if (this.tryEmitCollision('die-plate', i, impact)) {
            this.callbacks.onDiceHitPlate?.(impact);
          }
        } else {
          const j = this.diceBodies.indexOf(event.body);
          // Emit once per pair (this listener is the lower index).
          if (j > i && this.tryEmitCollision('die-die', i, impact, j)) {
            this.callbacks.onDiceHitDice?.(impact);
          }
        }
      });

      this.world.addBody(body);
      bodies.push(body);
    }

    this.diceBodies = bodies as [CANNON.Body, CANNON.Body, CANNON.Body];
    this.liftDiceAbovePlate();
  }

  /** Raise any die whose collider is intersecting the plate (tilted start poses). */
  private liftDiceAbovePlate(): void {
    const h = DIE_HALF;
    const tmp = new CANNON.Vec3();
    for (const b of this.diceBodies) {
      let minY = Infinity;
      for (const sx of [-h, h]) {
        for (const sy of [-h, h]) {
          for (const sz of [-h, h]) {
            tmp.set(sx, sy, sz);
            b.quaternion.vmult(tmp, tmp);
            minY = Math.min(minY, b.position.y + tmp.y);
          }
        }
      }
      const lift = 0.012 - minY;
      if (lift > 0) b.position.y += lift;
    }
  }

  public startShake(durationSeconds = QUICK_SHAKE_DURATION): void {
    this.holdActive = false;
    this.beginShakeInternal();
    this.shakeDuration = durationSeconds;
  }

  public beginHoldShake(): void {
    this.holdActive = true;
    this.shakeDuration = Infinity;
    this.beginShakeInternal();
  }

  public releaseHoldShake(minShakeSeconds = 1.15): void {
    if (this.phase !== 'shaking' || !this.holdActive) return;
    this.holdActive = false;
    const remaining = Math.max(0, minShakeSeconds - this.shakeElapsed);
    // No extra impulse: the motor eases off like a real shaker, then dice bounce on the pad.
    this.shakeDuration = this.shakeElapsed + remaining + MOTOR_FADE_DURATION;
  }

  private setDiceDamping(lin: number, ang: number): void {
    for (const b of this.diceBodies) {
      b.linearDamping = lin;
      b.angularDamping = ang;
    }
  }

  private beginShakeInternal(): void {
    this.shakeElapsed = 0;
    this.settleElapsed = 0;
    this.restStableTime = 0;
    this.coastAmp = 0;
    this.microNudgeCooldown = 0;
    this.alignTargets = null;
    this.alignProgress = 0;
    this.restLinRate = [1, 1, 1];
    this.restAngRate = [1, 1, 1];
    this.prevPose = null;
    this.lastSettleWasTimeout = false;
    this.simTime = 0;
    this.pendingCollisions = [];
    this.lastCollisionAt = {
      'die-die': [-Infinity, -Infinity, -Infinity],
      'die-plate': [-Infinity, -Infinity, -Infinity],
      'die-glass': [-Infinity, -Infinity, -Infinity],
    };
    this.plateContact.restitution = SicBoPhysicsWorld.PLATE_RESTITUTION;
    this.diceContact.restitution = SicBoPhysicsWorld.DICE_RESTITUTION;
    this.setDiceDamping(SicBoPhysicsWorld.NORMAL_LIN_DAMP, SicBoPhysicsWorld.NORMAL_ANG_DAMP);
    this.phase = 'shaking';
    this.liftDiceAbovePlate();

    // Launch hop ~0.5–1 die under apparent-size gravity (velocities scale with sqrt(|g|)).
    for (let i = 0; i < this.diceBodies.length; i++) {
      const b = this.diceBodies[i];
      b.wakeUp();
      const angle = (i / 3) * Math.PI * 2 + Math.random() * 1.1;
      const speed = 4 + Math.random() * 3.2;
      b.velocity.set(
        Math.cos(angle) * speed,
        8 + Math.random() * 4,
        Math.sin(angle) * speed,
      );
      b.angularVelocity.set(
        (Math.random() - 0.5) * 26,
        (Math.random() - 0.5) * 22,
        (Math.random() - 0.5) * 26,
      );
    }
  }

  public step(rawDt: number): void {
    const dt = Math.min(rawDt, 0.05);
    if (this.phase === 'idle' || this.phase === 'settled') {
      return;
    }

    // If the safety timeout already elapsed, start the flat-snap immediately
    // (do not integrate another physics frame that could tumble a cocked die first).
    if (this.phase === 'settling' && !this.alignTargets && this.settleElapsed > SETTLE_TIMEOUT) {
      this.lastSettleWasTimeout = true;
      this.beginFlatAlignment();
    }

    // Final flat-snap: every settle path (normal rest or safety timeout) ends here, so the
    // dice are exactly flat on the pad BEFORE readDiceTopFace() produces the result.
    if (this.alignTargets) {
      this.alignProgress = Math.min(1, this.alignProgress + dt / FLAT_ALIGN_DURATION);
      const k = this.alignProgress;
      const ease = k * k * (3 - 2 * k);
      const decay = Math.exp(-14 * dt);
      this.plateX *= decay;
      this.plateY *= decay;
      this.plateZ *= decay;

      for (let i = 0; i < 3; i++) {
        const b = this.diceBodies[i];
        const tgt = this.alignTargets[i];
        const q = slerpTuple(tgt.startQ, tgt.endQ, ease);
        b.quaternion.set(q[0], q[1], q[2], q[3]);
        b.position.set(
          tgt.startPos[0] + (tgt.endPos[0] - tgt.startPos[0]) * ease,
          tgt.startPos[1] + (tgt.endPos[1] - tgt.startPos[1]) * ease,
          tgt.startPos[2] + (tgt.endPos[2] - tgt.startPos[2]) * ease,
        );
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
      }

      if (this.alignProgress >= 1) {
        for (let i = 0; i < 3; i++) {
          const b = this.diceBodies[i];
          const e = this.alignTargets[i].endQ;
          b.quaternion.set(e[0], e[1], e[2], e[3]);
          b.sleep();
        }
        this.alignTargets = null;
        this.plateX = 0;
        this.plateY = 0;
        this.plateZ = 0;
        this.plateBody.position.set(0, -0.25, 0);
        this.plateBody.velocity.set(0, 0, 0);
        this.finalizeSettlement();
      }
      return;
    }

    const substeps = SicBoPhysicsWorld.SUBSTEPS;
    const subDt = dt / substeps;

    for (let s = 0; s < substeps; s++) {
      this.stepSubstep(subDt);
    }

    // Check settlement after motor shuts off
    if (this.phase === 'settling') {
      this.settleElapsed += dt;
      this.microNudgeCooldown = Math.max(0, this.microNudgeCooldown - dt);

      // Rest detection from how much each die actually moved this step. Instantaneous body
      // velocities never reach zero on a resting box (solver jitter ≈ 0.04 u/s, 0.17 rad/s),
      // which made almost every round fall through to the 4.2 s timeout.
      this.updateRestRates(dt);
      const allSlow = this.diceBodies.every(
        (b, i) =>
          this.restLinRate[i] < 0.15 &&
          this.restAngRate[i] < 0.30 &&
          b.velocity.length() < 0.50 &&
          b.angularVelocity.length() < 1.2,
      );
      const allFlat = this.diceBodies.every((b) => readDiceTopFace(b.quaternion).isFlat);
      const coasting = this.coastAmp > 0.12;

      // Only a whisper of extra damping after the residual ring has died away.
      if (!coasting && this.settleElapsed > 2.2) {
        this.setDiceDamping(SicBoPhysicsWorld.SETTLE_LIN_DAMP, SicBoPhysicsWorld.SETTLE_ANG_DAMP);
      }

      if (allSlow && allFlat && !coasting) {
        this.restStableTime += dt;
        if (this.restStableTime >= 0.55) {
          this.beginFlatAlignment();
        }
      } else if (allSlow && !allFlat && !coasting && this.microNudgeCooldown <= 0 && this.settleElapsed > 1.6) {
        // Prevent any die from remaining cocked against another die or rim
        this.microNudgeCooldown = 0.4;
        this.restStableTime = 0;
        for (const b of this.diceBodies) {
          if (!readDiceTopFace(b.quaternion).isFlat || b.position.y > DIE_HALF + 0.15) {
            b.velocity.x += (Math.random() - 0.5) * 4;
            b.velocity.y += 6.5;
            b.velocity.z += (Math.random() - 0.5) * 4;
            b.angularVelocity.x += (Math.random() - 0.5) * 12;
            b.angularVelocity.z += (Math.random() - 0.5) * 12;
          }
        }
      } else if (
        this.settleElapsed > 3.3 &&
        allFlat &&
        this.diceBodies.every(
          (b) => b.position.y < DIE_HALF + 0.12 && b.velocity.length() < 0.55 && b.angularVelocity.length() < 1.4,
        )
      ) {
        // Residual pad jitter: snap only once they have been down and flat for a while.
        this.beginFlatAlignment();
      } else if (this.settleElapsed > SETTLE_TIMEOUT) {
        // Hard safety timeout: seat every die flat on its nearest face (never freeze cocked).
        this.lastSettleWasTimeout = true;
        this.beginFlatAlignment();
      } else {
        this.restStableTime = 0;
      }
    }
  }

  private tryEmitCollision(
    kind: CollisionKind,
    die: number,
    impact: number,
    other?: number,
  ): boolean {
    if (die < 0 || die > 2) return false;
    if (impact < COLLISION_IMPACT_THRESHOLD[kind]) return false;
    const t = this.simTime;
    if (t - this.lastCollisionAt[kind][die] < COLLISION_COOLDOWN) return false;
    if (other != null && other >= 0 && other <= 2 && t - this.lastCollisionAt[kind][other] < COLLISION_COOLDOWN) {
      return false;
    }
    this.lastCollisionAt[kind][die] = t;
    if (other != null && other >= 0 && other <= 2) this.lastCollisionAt[kind][other] = t;
    const ev: CollisionEvent = {
      kind,
      impact: Math.round(impact * 100) / 100,
      die,
    };
    if (other != null) ev.other = other;
    this.pendingCollisions.push(ev);
    return true;
  }

  /** Drain collision events accumulated since the last call (used by the 30 Hz pose broadcast). */
  public drainCollisions(): CollisionEvent[] {
    const out = this.pendingCollisions;
    this.pendingCollisions = [];
    return out;
  }

  private stepSubstep(subDt: number): void {
    this.simTime += subDt;
    if (this.phase === 'shaking') {
      this.shakeElapsed += subDt;
      const t = this.shakeElapsed;
      const rampDown = this.holdActive
        ? 1.0
        : t > this.shakeDuration - MOTOR_FADE_DURATION
          ? Math.max(0, (this.shakeDuration - t) / MOTOR_FADE_DURATION)
          : 1.0;

      // Realistic electromagnetic casino shaker plate motion (vertical + subtle XY vibration)
      const prevPlateX = this.plateX;
      const prevPlateY = this.plateY;
      const prevPlateZ = this.plateZ;
      // ~0.8–1.1 mm shaker stroke at 11–18 Hz, scaled with sqrt(|g|) so hop
      // height stays similar under apparent-size gravity (full-Earth stroke
      // at this g would punch the dice into the lid).
      this.plateX = rampDown * 0.016 * Math.sin(t * 42 + 0.4);
      this.plateZ = rampDown * 0.016 * Math.cos(t * 36 + 1.1);
      this.plateY =
        rampDown *
        (0.032 * Math.sin(t * 70) + 0.013 * Math.sin(t * 112 + 0.7));

      const plateVx = (this.plateX - prevPlateX) / subDt;
      const plateVy = (this.plateY - prevPlateY) / subDt;
      const plateVz = (this.plateZ - prevPlateZ) / subDt;

      this.plateBody.position.set(this.plateX, this.plateY - 0.25, this.plateZ);
      this.plateBody.velocity.set(plateVx, plateVy, plateVz);

      // Plate-near bursts, scaled with gravity so the motor still lifts against ~398 unit g.
      for (let i = 0; i < this.diceBodies.length; i++) {
        const b = this.diceBodies[i];
        if (b.position.y < DIE_HALF + 0.28 && rampDown > 0.15) {
          const rx = b.position.x;
          const rz = b.position.z;
          const radialDist = Math.hypot(rx, rz) || 0.01;
          const tx = -rz / radialDist;
          const tz = rx / radialDist;

          const burst = (34 + 15 * Math.abs(Math.sin(t * 17 + i * 2.1))) * rampDown;
          b.applyForce(
            new CANNON.Vec3(
              (tx * 23 - rx * 12 + (Math.random() - 0.5) * 15) * rampDown,
              burst,
              (tz * 23 - rz * 12 + (Math.random() - 0.5) * 15) * rampDown,
            ),
            new CANNON.Vec3(
              b.position.x + (Math.random() - 0.5) * DIE_HALF * 0.5,
              b.position.y - DIE_HALF * 0.45,
              b.position.z + (Math.random() - 0.5) * DIE_HALF * 0.5,
            ),
          );
        }
      }

      if (!this.holdActive && this.shakeElapsed >= this.shakeDuration) {
        this.coastAmp = COAST_START_AMP;
        this.phase = 'settling';
      }
    } else {
      // Residual shaker ring (여운): keep oscillating with a decaying envelope so the
      // dice bounce and roll after the motor cuts, instead of dying in ~70 ms.
      const prevPlateX = this.plateX;
      const prevPlateY = this.plateY;
      const prevPlateZ = this.plateZ;
      this.coastAmp *= Math.exp(-subDt / COAST_TAU);
      const env = this.coastAmp;
      const t = this.simTime;
      if (env < 0.02) {
        this.coastAmp = 0;
        this.plateX *= Math.exp(-10 * subDt);
        this.plateY *= Math.exp(-10 * subDt);
        this.plateZ *= Math.exp(-10 * subDt);
        if (Math.hypot(this.plateX, this.plateY, this.plateZ) < 0.0005) {
          this.plateX = 0;
          this.plateY = 0;
          this.plateZ = 0;
        }
      } else {
        this.plateX = env * 0.016 * Math.sin(t * 42 + 0.4);
        this.plateZ = env * 0.016 * Math.cos(t * 36 + 1.1);
        this.plateY = env * (0.032 * Math.sin(t * 70) + 0.013 * Math.sin(t * 112 + 0.7));
        if (env > 0.12) {
          for (let i = 0; i < this.diceBodies.length; i++) {
            const b = this.diceBodies[i];
            if (b.position.y < DIE_HALF + 0.28) {
              const rx = b.position.x;
              const rz = b.position.z;
              const radialDist = Math.hypot(rx, rz) || 0.01;
              const tx = -rz / radialDist;
              const tz = rx / radialDist;
              const burst = (34 + 15 * Math.abs(Math.sin(t * 17 + i * 2.1))) * env;
              b.applyForce(
                new CANNON.Vec3(
                  (tx * 23 - rx * 12 + (Math.random() - 0.5) * 15) * env,
                  burst,
                  (tz * 23 - rz * 12 + (Math.random() - 0.5) * 15) * env,
                ),
                new CANNON.Vec3(
                  b.position.x + (Math.random() - 0.5) * DIE_HALF * 0.5,
                  b.position.y - DIE_HALF * 0.45,
                  b.position.z + (Math.random() - 0.5) * DIE_HALF * 0.5,
                ),
              );
            }
          }
        }
      }
      this.plateBody.position.set(this.plateX, this.plateY - 0.25, this.plateZ);
      this.plateBody.velocity.set(
        (this.plateX - prevPlateX) / subDt,
        (this.plateY - prevPlateY) / subDt,
        (this.plateZ - prevPlateZ) / subDt,
      );
    }

    this.world.step(subDt);

    // Enforce exact analytical concave glass dome & floor safety containment
    for (let i = 0; i < this.diceBodies.length; i++) {
      this.constrainDieInsideDome(this.diceBodies[i], i);
      this.clampBodySpeed(this.diceBodies[i]);
    }
  }

  private clampBodySpeed(body: CANNON.Body): void {
    const v = body.velocity.length();
    if (v > SicBoPhysicsWorld.MAX_LINEAR_SPEED) {
      body.velocity.scale(SicBoPhysicsWorld.MAX_LINEAR_SPEED / v, body.velocity);
    }
    const w = body.angularVelocity.length();
    if (w > SicBoPhysicsWorld.MAX_ANGULAR_SPEED) {
      body.angularVelocity.scale(SicBoPhysicsWorld.MAX_ANGULAR_SPEED / w, body.angularVelocity);
    }
  }

  private constrainDieInsideDome(body: CANNON.Body, dieIndex: number): void {
    const q = body.quaternion;
    const pos = body.position;
    const vel = body.velocity;
    const ang = body.angularVelocity;

    const eGlass = this.phase === 'shaking' ? 0.35 : 0.25;
    const muGlass = 0.24;

    let bestPen = 0;
    let bestNx = 0;
    let bestNy = 0;
    let bestNz = 0;
    let bestRx = 0;
    let bestRy = 0;
    let bestRz = 0;
    let bestVn = 0;

    for (let c = 0; c < LOCAL_CORNERS.length; c++) {
      const [lx, ly, lz] = LOCAL_CORNERS[c];
      const rx =
        lx * (1 - 2 * q.y * q.y - 2 * q.z * q.z) +
        ly * (2 * q.x * q.y - 2 * q.z * q.w) +
        lz * (2 * q.x * q.z + 2 * q.y * q.w);
      const ry =
        lx * (2 * q.x * q.y + 2 * q.z * q.w) +
        ly * (1 - 2 * q.x * q.x - 2 * q.z * q.z) +
        lz * (2 * q.y * q.z - 2 * q.x * q.w);
      const rz =
        lx * (2 * q.x * q.z - 2 * q.y * q.w) +
        ly * (2 * q.y * q.z + 2 * q.x * q.w) +
        lz * (1 - 2 * q.x * q.x - 2 * q.y * q.y);

      const wx = pos.x + rx;
      const wy = pos.y + ry;
      const wz = pos.z + rz;

      // Floor anti-tunnel only. Felt bounce is handled by the cannon-es plate contact
      // so we do not add a second restitution impulse here (that launched dice into the lid).
      const minCornerY = this.plateY + DIE_CORNER_RADIUS;
      if (wy < minCornerY) {
        pos.y += minCornerY - wy;
        if (vel.y < 0) vel.y = 0;
      }

      let pen = 0;
      let nx = 0;
      let ny = 0;
      let nz = 0;

      if (wy <= DOME_CYL_HEIGHT) {
        const rHoriz = Math.hypot(wx, wz);
        const maxR = DOME_INNER_RADIUS - DIE_CORNER_RADIUS;
        if (rHoriz > maxR && rHoriz > 1e-5) {
          pen = rHoriz - maxR;
          nx = -wx / rHoriz;
          nz = -wz / rHoriz;
        }
      } else {
        const dy = wy - DOME_CYL_HEIGHT;
        const dist = Math.hypot(wx, dy, wz);
        const maxR = DOME_INNER_RADIUS - DIE_CORNER_RADIUS;
        if (dist > maxR && dist > 1e-5) {
          pen = dist - maxR;
          nx = -wx / dist;
          ny = -dy / dist;
          nz = -wz / dist;
        }
      }

      if (pen > 0) {
        pos.x += nx * pen;
        pos.y += ny * pen;
        pos.z += nz * pen;

        const vcx = vel.x + (ang.y * rz - ang.z * ry);
        const vcy = vel.y + (ang.z * rx - ang.x * rz);
        const vcz = vel.z + (ang.x * ry - ang.y * rx);
        const vn = vcx * nx + vcy * ny + vcz * nz;
        if (pen > bestPen) {
          bestPen = pen;
          bestNx = nx;
          bestNy = ny;
          bestNz = nz;
          bestRx = rx;
          bestRy = ry;
          bestRz = rz;
          bestVn = vn;
        }
      }
    }

    // One glass impulse per die per substep (deepest corner) so 8 corners cannot stack energy.
    if (bestPen > 0 && bestVn < 0) {
      const nx = bestNx;
      const ny = bestNy;
      const nz = bestNz;
      const rx = bestRx;
      const ry = bestRy;
      const rz = bestRz;
      const vn = bestVn;

      const rcnX = ry * nz - rz * ny;
      const rcnY = rz * nx - rx * nz;
      const rcnZ = rx * ny - ry * nx;

      const effInvMass = this.invMass + this.invInertia * (rcnX * rcnX + rcnY * rcnY + rcnZ * rcnZ);
      const jn = (-(1 + eGlass) * vn) / effInvMass;

      const jnx = jn * nx;
      const jny = jn * ny;
      const jnz = jn * nz;

      vel.x += jnx * this.invMass;
      vel.y += jny * this.invMass;
      vel.z += jnz * this.invMass;

      ang.x += (ry * jnz - rz * jny) * this.invInertia;
      ang.y += (rz * jnx - rx * jnz) * this.invInertia;
      ang.z += (rx * jny - ry * jnx) * this.invInertia;

      const vcx = vel.x + (ang.y * rz - ang.z * ry);
      const vcy = vel.y + (ang.z * rx - ang.x * rz);
      const vcz = vel.z + (ang.x * ry - ang.y * rx);
      const vtx = vcx - vn * nx;
      const vty = vcy - vn * ny;
      const vtz = vcz - vn * nz;
      const vtLen = Math.hypot(vtx, vty, vtz);
      if (vtLen > 1e-4) {
        const tx = -vtx / vtLen;
        const ty = -vty / vtLen;
        const tz = -vtz / vtLen;
        const jt = Math.min(vtLen * this.dieMass * 0.45, muGlass * jn);

        const jtx = jt * tx;
        const jty = jt * ty;
        const jtz = jt * tz;

        vel.x += jtx * this.invMass;
        vel.y += jty * this.invMass;
        vel.z += jtz * this.invMass;

        ang.x += (ry * jtz - rz * jty) * this.invInertia;
        ang.y += (rz * jtx - rx * jtz) * this.invInertia;
        ang.z += (rx * jty - ry * jtx) * this.invInertia;
      }

      if (this.tryEmitCollision('die-glass', dieIndex, -vn)) {
        this.callbacks.onDiceHitGlass?.(-vn);
      }
    }
  }

  /**
   * Starts the short flat-snap to the nearest face for all three dice. Target orientation is
   * computeNearestFlatQuaternion (the face readDiceTopFace already reports as highest), target
   * position is resting on the pad with footprints separated and inside the dome.
   */
  private beginFlatAlignment(): void {
    if (this.alignTargets) return;
    const flats = this.diceBodies.map((b) => computeNearestFlatQuaternion(b.quaternion));
    const yaws = flats.map((f) => flatYaw(f));
    const layout = resolveRestLayout(
      this.diceBodies.map((b) => [b.position.x, b.position.z] as [number, number]),
      yaws,
    );
    this.alignProgress = 0;
    this.alignTargets = this.diceBodies.map((b, i) => {
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      const f = flats[i];
      return {
        startQ: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
        endQ: [f.x, f.y, f.z, f.w],
        startPos: [b.position.x, b.position.y, b.position.z],
        endPos: [layout[i][0], DIE_HALF, layout[i][1]],
      };
    });
  }

  private updateRestRates(dt: number): void {
    const cur = this.diceBodies.map(
      (b) =>
        [b.position.x, b.position.y, b.position.z, b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w] as [
          number, number, number, number, number, number, number,
        ],
    );
    if (this.prevPose && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.08);
      for (let i = 0; i < cur.length; i++) {
        const a = this.prevPose[i];
        const c = cur[i];
        const lin = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]) / dt;
        const dot = Math.min(1, Math.abs(a[3] * c[3] + a[4] * c[4] + a[5] * c[5] + a[6] * c[6]));
        const ang = (2 * Math.acos(dot)) / dt;
        this.restLinRate[i] += (lin - this.restLinRate[i]) * k;
        this.restAngRate[i] += (ang - this.restAngRate[i]) * k;
      }
    }
    this.prevPose = cur;
  }

  /** True while the final flat-snap is animating (phase is still 'settling'). */
  public isAligning(): boolean {
    return this.alignTargets !== null;
  }

  private finalizeSettlement(): void {
    this.phase = 'settled';
    const faces = this.diceBodies.map((b) => readDiceTopFace(b.quaternion).face) as DiceRoll;
    this.callbacks.onSettled?.(faces);
  }

  public getCurrentFaces(): DiceRoll {
    return this.diceBodies.map((b) => readDiceTopFace(b.quaternion).face) as DiceRoll;
  }
}
