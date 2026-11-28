import * as CANNON from 'cannon-es';
import { computeNearestFlatQuaternion, readDiceTopFace } from '../game/diceOrientation';
import type { DiceRoll } from '../game/sicboRules';

export const DIE_SIZE = 0.56;
export const DIE_HALF = DIE_SIZE / 2;
export const DIE_CORNER_RADIUS = 0.032;
export const DOME_INNER_RADIUS = 2.02;
export const DOME_CYL_HEIGHT = 1.38;

export type ShakerPhase = 'idle' | 'shaking' | 'settling' | 'settled';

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
  startY: number;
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
  private restStableTime = 0;
  private microNudgeCooldown = 0;
  private alignTargets: AlignTarget[] | null = null;
  private alignProgress = 0;
  private callbacks: PhysicsCallbacks;

  private readonly dieMass = 1.0;
  private readonly invMass = 1.0;
  // Uniform cube inertia I = (1/6) * m * L^2
  private readonly invInertia = 6.0 / (1.0 * DIE_SIZE * DIE_SIZE);

  constructor(callbacks: PhysicsCallbacks = {}) {
    this.callbacks = callbacks;

    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -32, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    const solver = new CANNON.GSSolver();
    solver.iterations = 20;
    solver.tolerance = 0.0005;
    this.world.solver = solver;

    const diceMat = new CANNON.Material('dice');
    const plateMat = new CANNON.Material('plate');

    this.world.addContactMaterial(
      new CANNON.ContactMaterial(diceMat, diceMat, {
        friction: 0.28,
        restitution: 0.32,
        contactEquationStiffness: 1e7,
        contactEquationRelaxation: 3,
      }),
    );

    this.world.addContactMaterial(
      new CANNON.ContactMaterial(diceMat, plateMat, {
        friction: 0.7,
        restitution: 0.28,
        contactEquationStiffness: 1e7,
        contactEquationRelaxation: 3,
      }),
    );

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

    // Three rigid-body casino dice (DIE_SIZE = 0.56)
    const dieShape = new CANNON.Box(new CANNON.Vec3(DIE_HALF, DIE_HALF, DIE_HALF));
    const initialOffsets: Array<[number, number, number]> = [
      [-0.66, DIE_HALF + 0.01, 0.34],
      [0.66, DIE_HALF + 0.01, 0.28],
      [0.0, DIE_HALF + 0.01, -0.64],
    ];

    const bodies: CANNON.Body[] = [];
    for (let i = 0; i < 3; i++) {
      const [ix, iy, iz] = initialOffsets[i];
      const body = new CANNON.Body({
        mass: this.dieMass,
        material: diceMat,
        position: new CANNON.Vec3(ix, iy, iz),
        linearDamping: 0.06,
        angularDamping: 0.08,
      });
      body.addShape(dieShape);
      // Initial faces: 1, 2, 3 facing up cleanly for showcase presentation
      if (i === 1) body.quaternion.setFromEuler(-Math.PI / 2, 0.35, 0);
      else if (i === 2) body.quaternion.setFromEuler(0, -0.4, Math.PI / 2);
      else body.quaternion.setFromEuler(0, 0.25, 0);

      body.addEventListener('collide', (event: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
        const impact = Math.abs(event.contact.getImpactVelocityAlongNormal());
        if (event.body === this.plateBody) {
          this.callbacks.onDiceHitPlate?.(impact);
        } else {
          this.callbacks.onDiceHitDice?.(impact);
        }
      });

      this.world.addBody(body);
      bodies.push(body);
    }

    this.diceBodies = bodies as [CANNON.Body, CANNON.Body, CANNON.Body];
  }

  public startShake(durationSeconds = 1.9): void {
    this.holdActive = false;
    this.shakeDuration = durationSeconds;
    this.beginShakeInternal();
  }

  public beginHoldShake(): void {
    this.holdActive = true;
    this.shakeDuration = Infinity;
    this.beginShakeInternal();
  }

  public releaseHoldShake(minShakeSeconds = 1.15): void {
    if (this.phase !== 'shaking') return;
    this.holdActive = false;
    this.shakeDuration = Math.max(minShakeSeconds, this.shakeElapsed + 0.18);
  }

  private beginShakeInternal(): void {
    this.shakeElapsed = 0;
    this.settleElapsed = 0;
    this.restStableTime = 0;
    this.microNudgeCooldown = 0;
    this.alignTargets = null;
    this.alignProgress = 0;
    this.phase = 'shaking';

    // Calm, authentic casino electromagnetic launch (vy 3..5)
    for (let i = 0; i < this.diceBodies.length; i++) {
      const b = this.diceBodies[i];
      b.wakeUp();
      const angle = (i / 3) * Math.PI * 2 + Math.random() * 1.1;
      const speed = 1.5 + Math.random() * 1.8;
      b.velocity.set(
        Math.cos(angle) * speed,
        3.0 + Math.random() * 2.0,
        Math.sin(angle) * speed,
      );
      b.angularVelocity.set(
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 18,
      );
    }
  }

  public step(rawDt: number): void {
    const dt = Math.min(rawDt, 0.05);
    if (this.phase === 'idle' || this.phase === 'settled') {
      return;
    }

    // If 4.2s timeout triggered flat-slerp recovery, smoothly slerp to closest flat face before finalizing
    if (this.alignTargets) {
      this.alignProgress = Math.min(1, this.alignProgress + dt / 0.18);
      const decay = Math.exp(-14 * dt);
      this.plateX *= decay;
      this.plateY *= decay;
      this.plateZ *= decay;
      if (Math.hypot(this.plateX, this.plateY, this.plateZ) < 0.001) {
        this.plateX = 0;
        this.plateY = 0;
        this.plateZ = 0;
      }

      for (let i = 0; i < 3; i++) {
        const b = this.diceBodies[i];
        const tgt = this.alignTargets[i];
        const q = slerpTuple(tgt.startQ, tgt.endQ, this.alignProgress);
        b.quaternion.set(q[0], q[1], q[2], q[3]);
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        if (tgt.startY > DIE_HALF + 0.02) {
          b.position.y = tgt.startY + (DIE_HALF - tgt.startY) * this.alignProgress;
        }
      }

      if (this.alignProgress >= 1) {
        this.alignTargets = null;
        this.plateX = 0;
        this.plateY = 0;
        this.plateZ = 0;
        this.finalizeSettlement();
      }
      return;
    }

    const substeps = 6;
    const subDt = dt / substeps;

    for (let s = 0; s < substeps; s++) {
      this.stepSubstep(subDt);
    }

    // Check settlement after motor shuts off
    if (this.phase === 'settling') {
      this.settleElapsed += dt;
      this.microNudgeCooldown = Math.max(0, this.microNudgeCooldown - dt);

      const allSlow = this.diceBodies.every(
        (b) => b.velocity.length() < 0.075 && b.angularVelocity.length() < 0.16,
      );
      const allFlat = this.diceBodies.every((b) => readDiceTopFace(b.quaternion).isFlat);

      if (allSlow && allFlat) {
        this.restStableTime += dt;
        if (this.restStableTime >= 0.32) {
          this.finalizeSettlement();
        }
      } else if (allSlow && !allFlat && this.microNudgeCooldown <= 0) {
        // Prevent any die from remaining cocked against another die or rim
        this.microNudgeCooldown = 0.35;
        this.restStableTime = 0;
        for (const b of this.diceBodies) {
          if (!readDiceTopFace(b.quaternion).isFlat || b.position.y > DIE_HALF + 0.15) {
            b.velocity.x += (Math.random() - 0.5) * 1.8;
            b.velocity.y += 1.6;
            b.velocity.z += (Math.random() - 0.5) * 1.8;
            b.angularVelocity.x += (Math.random() - 0.5) * 6;
            b.angularVelocity.z += (Math.random() - 0.5) * 6;
          }
        }
      } else if (this.settleElapsed > 4.2) {
        // Hard safety timeout: slerp smoothly to nearest flat orientation instead of freezing cocked
        this.alignProgress = 0;
        this.alignTargets = this.diceBodies.map((b) => {
          b.velocity.set(0, 0, 0);
          b.angularVelocity.set(0, 0, 0);
          const flat = computeNearestFlatQuaternion(b.quaternion);
          return {
            startQ: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
            endQ: [flat.x, flat.y, flat.z, flat.w],
            startY: b.position.y,
          };
        });
      } else {
        this.restStableTime = 0;
      }
    }
  }

  private stepSubstep(subDt: number): void {
    if (this.phase === 'shaking') {
      this.shakeElapsed += subDt;
      const t = this.shakeElapsed;
      const rampDown = this.holdActive
        ? 1.0
        : t > this.shakeDuration - 0.25
          ? Math.max(0, (this.shakeDuration - t) / 0.25)
          : 1.0;

      // Realistic electromagnetic casino shaker plate motion (vertical + subtle XY vibration)
      const prevPlateX = this.plateX;
      const prevPlateY = this.plateY;
      const prevPlateZ = this.plateZ;
      this.plateX = rampDown * 0.022 * Math.sin(t * 42 + 0.4);
      this.plateZ = rampDown * 0.022 * Math.cos(t * 36 + 1.1);
      this.plateY =
        rampDown *
        (0.052 * Math.sin(t * 70) + 0.024 * Math.sin(t * 112 + 0.7));

      const plateVx = (this.plateX - prevPlateX) / subDt;
      const plateVy = (this.plateY - prevPlateY) / subDt;
      const plateVz = (this.plateZ - prevPlateZ) / subDt;

      this.plateBody.position.set(this.plateX, this.plateY - 0.25, this.plateZ);
      this.plateBody.velocity.set(plateVx, plateVy, plateVz);

      // Gentle swirling/pneumatic shaker bursts (8-12) without forced spin replenishment
      for (let i = 0; i < this.diceBodies.length; i++) {
        const b = this.diceBodies[i];
        if (b.position.y < 0.85 && rampDown > 0.15) {
          const rx = b.position.x;
          const rz = b.position.z;
          const radialDist = Math.hypot(rx, rz) || 0.01;
          const tx = -rz / radialDist;
          const tz = rx / radialDist;

          const burst = (8.0 + 4.0 * Math.abs(Math.sin(t * 17 + i * 2.1))) * rampDown;
          b.applyForce(
            new CANNON.Vec3(
              (tx * 7.5 - rx * 3.5 + (Math.random() - 0.5) * 5.0) * rampDown,
              burst,
              (tz * 7.5 - rz * 3.5 + (Math.random() - 0.5) * 5.0) * rampDown,
            ),
            new CANNON.Vec3(
              b.position.x + (Math.random() - 0.5) * 0.14,
              b.position.y - 0.12,
              b.position.z + (Math.random() - 0.5) * 0.14,
            ),
          );
        }
      }

      if (!this.holdActive && this.shakeElapsed >= this.shakeDuration) {
        this.phase = 'settling';
      }
    } else {
      // Exponentially damp plate displacement smoothly back to rest (no instant snap)
      const prevPlateX = this.plateX;
      const prevPlateY = this.plateY;
      const prevPlateZ = this.plateZ;
      const decay = Math.exp(-14 * subDt);
      this.plateX *= decay;
      this.plateY *= decay;
      this.plateZ *= decay;
      if (Math.hypot(this.plateX, this.plateY, this.plateZ) < 0.0005) {
        this.plateX = 0;
        this.plateY = 0;
        this.plateZ = 0;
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
      this.constrainDieInsideDome(this.diceBodies[i]);
    }
  }

  private constrainDieInsideDome(body: CANNON.Body): void {
    const q = body.quaternion;
    const pos = body.position;
    const vel = body.velocity;
    const ang = body.angularVelocity;

    const eGlass = this.phase === 'shaking' ? 0.35 : 0.25;
    const muGlass = 0.24;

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

      // 1. Floor anti-tunnel safety below kinematic plate
      const minCornerY = this.plateY + DIE_CORNER_RADIUS;
      if (wy < minCornerY) {
        const pen = minCornerY - wy;
        pos.y += pen;
        if (vel.y < 0) {
          vel.y = -vel.y * 0.28;
        }
      }

      // 2. Concave glass cylinder + hemispherical dome wall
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
          ny = 0;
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
        if (vn < 0) {
          const rcnX = ry * nz - rz * ny;
          const rcnY = rz * nx - rx * nz;
          const rcnZ = rx * ny - ry * nx;

          const effInvMass =
            this.invMass + this.invInertia * (rcnX * rcnX + rcnY * rcnY + rcnZ * rcnZ);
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

          this.callbacks.onDiceHitGlass?.(-vn);
        }
      }
    }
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
