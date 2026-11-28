import * as THREE from 'three';

const PIP_LAYOUTS: Record<number, ReadonlyArray<[number, number]>> = {
  1: [[0.5, 0.5]],
  2: [
    [0.27, 0.27],
    [0.73, 0.73],
  ],
  3: [
    [0.26, 0.26],
    [0.5, 0.5],
    [0.74, 0.74],
  ],
  4: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  5: [
    [0.26, 0.26],
    [0.74, 0.26],
    [0.5, 0.5],
    [0.26, 0.74],
    [0.74, 0.74],
  ],
  6: [
    [0.28, 0.24],
    [0.72, 0.24],
    [0.28, 0.5],
    [0.72, 0.5],
    [0.28, 0.76],
    [0.72, 0.76],
  ],
};

export interface DiceFaceMaterialSet {
  materials: THREE.MeshPhysicalMaterial[];
  dispose: () => void;
}

/**
 * Generates high-resolution ivory resin dice face textures with:
 * - Tangent-space normalMap computed from a smooth concave spherical dimple heightfield
 * - RoughnessMap giving 0.28 effective glossy resin vs ~0.85 matte recessed pip paint
 * - ClearcoatMap keeping glossy clearcoat on the ivory shell and matte inside the drilled pips
 * Face index order matches BoxGeometry material groups:
 * 0:+X (3), 1:-X (4), 2:+Y (1), 3:-Y (6), 4:+Z (2), 5:-Z (5)
 */
export function createCasinoDiceMaterials(maxAnisotropy: number): DiceFaceMaterialSet {
  const faceOrder: Array<1 | 2 | 3 | 4 | 5 | 6> = [3, 4, 1, 6, 2, 5];
  const textures: THREE.Texture[] = [];
  const materials: THREE.MeshPhysicalMaterial[] = [];

  const size = 512;

  for (const faceValue of faceOrder) {
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const ctx = colorCanvas.getContext('2d')!;

    // Pure neutral-bright base so material.color (0xf3eee6) renders exact warm urea-resin ivory
    const baseGrad = ctx.createRadialGradient(
      size * 0.45,
      size * 0.42,
      size * 0.08,
      size * 0.5,
      size * 0.5,
      size * 0.72,
    );
    baseGrad.addColorStop(0, '#ffffff');
    baseGrad.addColorStop(0.75, '#faf8f4');
    baseGrad.addColorStop(1, '#efebe3');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, size, size);

    // Subtle organic resin micro-speckle
    ctx.fillStyle = 'rgba(110, 95, 72, 0.025)';
    for (let i = 0; i < 420; i++) {
      const rx = ((i * 73) % 497) + 8;
      const ry = ((i * 139) % 497) + 8;
      ctx.fillRect(rx, ry, 2, 2);
    }

    // Roughness & Clearcoat masks (grayscale)
    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;
    // Base resin effective roughness: 84/255 * material.roughness(0.85) = 0.28
    rctx.fillStyle = 'rgb(84, 84, 84)';
    rctx.fillRect(0, 0, size, size);

    const coatCanvas = document.createElement('canvas');
    coatCanvas.width = size;
    coatCanvas.height = size;
    const cctx = coatCanvas.getContext('2d')!;
    cctx.fillStyle = 'rgb(255, 255, 255)';
    cctx.fillRect(0, 0, size, size);

    // Analytic heightfield for tangent-space normal map (drilled spherical bowl dimples)
    const heightField = new Float32Array(size * size);

    const pips = PIP_LAYOUTS[faceValue];
    const isRed = faceValue === 1 || faceValue === 4;
    const pipRadius = faceValue === 1 ? size * 0.148 : size * 0.094;
    const bevelRadius = pipRadius * 1.12;

    for (const [nx, ny] of pips) {
      const cx = nx * size;
      const cy = ny * size;

      // Subtle chamfered ivory bevel shadow around the drilled hole edge
      const rimGrad = ctx.createRadialGradient(
        cx,
        cy,
        pipRadius * 0.9,
        cx,
        cy,
        bevelRadius,
      );
      rimGrad.addColorStop(0, 'rgba(20, 14, 10, 0.28)');
      rimGrad.addColorStop(0.55, 'rgba(50, 40, 30, 0.10)');
      rimGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.beginPath();
      ctx.arc(cx, cy, bevelRadius, 0, Math.PI * 2);
      ctx.fillStyle = rimGrad;
      ctx.fill();

      // Matte recessed pip paint with slight concave darkening toward center
      const paintGrad = ctx.createRadialGradient(
        cx - pipRadius * 0.15,
        cy - pipRadius * 0.15,
        pipRadius * 0.08,
        cx,
        cy,
        pipRadius,
      );
      if (isRed) {
        paintGrad.addColorStop(0, '#c81e1e');
        paintGrad.addColorStop(0.7, '#991b1b');
        paintGrad.addColorStop(1, '#5f0f0f');
      } else {
        paintGrad.addColorStop(0, '#171c26');
        paintGrad.addColorStop(0.75, '#0b0e14');
        paintGrad.addColorStop(1, '#040508');
      }
      ctx.beginPath();
      ctx.arc(cx, cy, pipRadius, 0, Math.PI * 2);
      ctx.fillStyle = paintGrad;
      ctx.fill();

      // Matte paint roughness inside pip (255 -> 0.85 effective)
      rctx.beginPath();
      rctx.arc(cx, cy, pipRadius * 0.98, 0, Math.PI * 2);
      rctx.fillStyle = 'rgb(255, 255, 255)';
      rctx.fill();

      // Suppress clearcoat inside matte drilled pip cavity
      cctx.beginPath();
      cctx.arc(cx, cy, pipRadius * 0.98, 0, Math.PI * 2);
      cctx.fillStyle = 'rgb(28, 28, 28)';
      cctx.fill();

      // Carve deep spherical dimple into heightfield
      const minX = Math.max(0, Math.floor(cx - bevelRadius - 2));
      const maxX = Math.min(size - 1, Math.ceil(cx + bevelRadius + 2));
      const minY = Math.max(0, Math.floor(cy - bevelRadius - 2));
      const maxY = Math.min(size - 1, Math.ceil(cy + bevelRadius + 2));
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dist = Math.hypot(px - cx, py - cy);
          if (dist < bevelRadius) {
            const u = dist / bevelRadius;
            // Smooth deep bowl with sharp drilled lip
            const depth = -1.0 * Math.pow(Math.max(0, 1 - u * u), 0.72);
            const idx = py * size + px;
            heightField[idx] = Math.min(heightField[idx], depth);
          }
        }
      }
    }

    // Convert heightfield into tangent-space RGB normal map via Sobel gradients
    const normalCanvas = document.createElement('canvas');
    normalCanvas.width = size;
    normalCanvas.height = size;
    const nctx = normalCanvas.getContext('2d')!;
    const normalImg = nctx.createImageData(size, size);
    const nd = normalImg.data;
    const strength = 5.2;

    for (let y = 0; y < size; y++) {
      const ym = Math.max(0, y - 1);
      const yp = Math.min(size - 1, y + 1);
      for (let x = 0; x < size; x++) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(size - 1, x + 1);

        const tl = heightField[ym * size + xm];
        const t = heightField[ym * size + x];
        const tr = heightField[ym * size + xp];
        const l = heightField[y * size + xm];
        const r = heightField[y * size + xp];
        const bl = heightField[yp * size + xm];
        const b = heightField[yp * size + x];
        const br = heightField[yp * size + xp];

        const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
        const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);

        let nx = -dx * strength;
        let ny = dy * strength;
        let nz = 1.0;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;

        const outIdx = (y * size + x) * 4;
        nd[outIdx] = Math.round((nx * 0.5 + 0.5) * 255);
        nd[outIdx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        nd[outIdx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        nd[outIdx + 3] = 255;
      }
    }
    nctx.putImageData(normalImg, 0, 0);

    const map = new THREE.CanvasTexture(colorCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = maxAnisotropy;

    const normalMap = new THREE.CanvasTexture(normalCanvas);
    normalMap.anisotropy = maxAnisotropy;

    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    roughnessMap.anisotropy = maxAnisotropy;

    const clearcoatMap = new THREE.CanvasTexture(coatCanvas);
    clearcoatMap.anisotropy = maxAnisotropy;

    textures.push(map, normalMap, roughnessMap, clearcoatMap);

    materials.push(
      new THREE.MeshPhysicalMaterial({
        color: 0xf3eee6,
        map,
        normalMap,
        normalScale: new THREE.Vector2(1.9, 1.9),
        roughness: 0.85,
        roughnessMap,
        metalness: 0.0,
        clearcoat: 0.8,
        clearcoatRoughness: 0.2,
        clearcoatMap,
        envMapIntensity: 1.0,
      }),
    );
  }

  return {
    materials,
    dispose: () => {
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}

export function createFeltTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#072b20';
  ctx.fillRect(0, 0, size, size);

  const b = document.createElement('canvas');
  b.width = size;
  b.height = size;
  const bctx = b.getContext('2d')!;
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 42000; i++) {
    const x = (i * 131 + ((i >> 9) * 37)) % size;
    const y = (i * 257 + ((i >> 8) * 19)) % size;
    const light = i % 3 === 0;
    ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.025)' : 'rgba(0, 0, 0, 0.035)';
    ctx.fillRect(x, y, 1, 1);

    bctx.fillStyle = light ? '#9a9a9a' : '#646464';
    bctx.fillRect(x, y, 1, 1);
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(14, 14);
  map.anisotropy = maxAnisotropy;

  const bumpMap = new THREE.CanvasTexture(b);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(14, 14);
  bumpMap.anisotropy = maxAnisotropy;

  return { map, bumpMap };
}

export function createShakerPadTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  const grad = ctx.createRadialGradient(size / 2, size / 2, 16, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0, '#6e0e18');
  grad.addColorStop(0.7, '#4d0810');
  grad.addColorStop(1, '#260307');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(222, 185, 86, 0.55)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.44, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(222, 185, 86, 0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.32, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 4000; i++) {
    const x = (i * 89) % size;
    const y = (i * 151) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.04)';
    ctx.fillRect(x, y, 2, 2);
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAnisotropy;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = 256;
  bumpCanvas.height = 256;
  const bctx = bumpCanvas.getContext('2d')!;
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5000; i++) {
    bctx.fillStyle = i % 2 === 0 ? '#969696' : '#686868';
    bctx.fillRect((i * 53) % 256, (i * 107) % 256, 2, 2);
  }
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(4, 4);

  return { map, bumpMap };
}

export function createMahoganyTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#2d140c';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 2) {
    const wave = Math.sin(y * 0.045) * 14 + Math.cos(y * 0.13) * 6;
    const shade = 28 + Math.floor((Math.sin((y + wave) * 0.18) + 1) * 12);
    ctx.fillStyle = `rgb(${shade + 22}, ${Math.floor(shade * 0.55)}, ${Math.floor(shade * 0.35)})`;
    ctx.fillRect(0, y, size, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}
