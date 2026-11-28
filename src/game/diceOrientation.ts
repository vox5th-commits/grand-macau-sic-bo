export interface QuatLike {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface DiceFaceReading {
  face: 1 | 2 | 3 | 4 | 5 | 6;
  upAlignment: number;
  isFlat: boolean;
}

const FACE_LOCAL_NORMALS: ReadonlyArray<{
  face: 1 | 2 | 3 | 4 | 5 | 6;
  nx: number;
  ny: number;
  nz: number;
}> = [
  { face: 3, nx: 1, ny: 0, nz: 0 },   // +X
  { face: 4, nx: -1, ny: 0, nz: 0 },  // -X
  { face: 1, nx: 0, ny: 1, nz: 0 },   // +Y
  { face: 6, nx: 0, ny: -1, nz: 0 },  // -Y
  { face: 2, nx: 0, ny: 0, nz: 1 },   // +Z
  { face: 5, nx: 0, ny: 0, nz: -1 },  // -Z
];

function rotateVector(q: QuatLike, nx: number, ny: number, nz: number): [number, number, number] {
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;

  const ix = qw * nx + qy * nz - qz * ny;
  const iy = qw * ny + qz * nx - qx * nz;
  const iz = qw * nz + qx * ny - qy * nx;
  const iw = -qx * nx - qy * ny - qz * nz;

  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/**
 * Determines which die face (1-6) is pointing closest to World +Y
 * from its physics rigid-body quaternion.
 */
export function readDiceTopFace(q: QuatLike, flatThreshold = 0.96): DiceFaceReading {
  let bestFace: 1 | 2 | 3 | 4 | 5 | 6 = 1;
  let bestDot = -Infinity;

  for (let i = 0; i < FACE_LOCAL_NORMALS.length; i++) {
    const f = FACE_LOCAL_NORMALS[i];
    const [, wy] = rotateVector(q, f.nx, f.ny, f.nz);
    if (wy > bestDot) {
      bestDot = wy;
      bestFace = f.face;
    }
  }

  return {
    face: bestFace,
    upAlignment: bestDot,
    isFlat: bestDot >= flatThreshold,
  };
}

/**
 * Computes the nearest flat quaternion that aligns the die's currently-highest face
 * cleanly with World +Y while preserving its natural resting yaw.
 */
export function computeNearestFlatQuaternion(q: QuatLike): {
  x: number;
  y: number;
  z: number;
  w: number;
  face: 1 | 2 | 3 | 4 | 5 | 6;
} {
  let best = FACE_LOCAL_NORMALS[2];
  let bestVec: [number, number, number] = [0, 1, 0];
  let bestDot = -Infinity;

  for (let i = 0; i < FACE_LOCAL_NORMALS.length; i++) {
    const f = FACE_LOCAL_NORMALS[i];
    const wv = rotateVector(q, f.nx, f.ny, f.nz);
    if (wv[1] > bestDot) {
      bestDot = wv[1];
      best = f;
      bestVec = wv;
    }
  }

  // Shortest-arc quaternion from bestVec -> (0, 1, 0)
  const [wx, wy, wz] = bestVec;
  let ax: number;
  let ay: number;
  let az: number;
  let aw: number;

  if (wy > 0.99999) {
    ax = 0;
    ay = 0;
    az = 0;
    aw = 1;
  } else if (wy < -0.99999) {
    ax = 1;
    ay = 0;
    az = 0;
    aw = 0;
  } else {
    // cross(bestVec, (0, 1, 0)) = (-wz, 0, wx)
    ax = -wz;
    ay = 0;
    az = wx;
    aw = 1 + wy;
    const len = Math.hypot(ax, ay, az, aw) || 1;
    ax /= len;
    ay /= len;
    az /= len;
    aw /= len;
  }

  // target = qAlign * q
  const rx = aw * q.x + ax * q.w + ay * q.z - az * q.y;
  const ry = aw * q.y - ax * q.z + ay * q.w + az * q.x;
  const rz = aw * q.z + ax * q.y - ay * q.x + az * q.w;
  const rw = aw * q.w - ax * q.x - ay * q.y - az * q.z;
  const rLen = Math.hypot(rx, ry, rz, rw) || 1;

  return {
    x: rx / rLen,
    y: ry / rLen,
    z: rz / rLen,
    w: rw / rLen,
    face: best.face,
  };
}
