import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { SSAOPass } from 'three/addons/postprocessing/SSAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { DiceRoll } from '../game/sicboRules';
import type { PhysicsPoseSnapshot } from '../game/multiplayerTypes';
import type { CasinoAudioEngine } from '../audio/casinoAudio';
import {
  createCasinoDiceMaterials,
  createFeltTextures,
  createMahoganyTexture,
  createShakerPadTextures,
} from '../three/diceTextures';
import {
  DIE_CORNER_RADIUS,
  DIE_HALF,
  DIE_SIZE,
  DOME_CYL_HEIGHT,
  DOME_INNER_RADIUS,
  INITIAL_DIE_OFFSETS,
  SicBoPhysicsWorld,
  type ShakerPhase,
} from '../three/shakerPhysics';

export type CameraPreset = 'table' | 'closeup' | 'overhead';

export interface SicBoDomeHandle {
  triggerShake: (durationSec?: number) => void;
  beginHoldShake: () => void;
  endHoldShake: () => void;
  applyRemotePose: (phase: ShakerPhase, pose: PhysicsPoseSnapshot) => void;
  setCameraPreset: (preset: CameraPreset) => void;
}

interface SicBoDomeCanvasProps {
  cameraPreset: CameraPreset;
  coverMode: boolean;
  remoteSynced?: boolean;
  /** Skip the WebGL rAF loop while the canvas is hidden (portrait betting tab). */
  suspended?: boolean;
  audio: CasinoAudioEngine;
  onPhaseChange: (phase: ShakerPhase) => void;
  onSettled: (dice: DiceRoll) => void;
  onDiceLivePreview?: (dice: DiceRoll) => void;
}

const CAMERA_PRESETS: Record<
  CameraPreset,
  { pos: [number, number, number]; target: [number, number, number] }
> = {
  // Re-framed for the 0.65 casino dice so a close-up still shows all three in frame.
  table: { pos: [0, 4.75, 7.85], target: [0, 1.42, 0] }, // full dome + knob in frame
  closeup: { pos: [0, 2.05, 3.28], target: [0, 0.4, 0] },
  overhead: { pos: [0, 6.1, 1.85], target: [0, 0.42, 0] },
};

function computeResponsiveFov(width: number, height: number): number {
  const aspect = width / Math.max(1, height);
  if (aspect >= 1) return 36;
  const baseHalfRad = THREE.MathUtils.degToRad(36 / 2);
  const portraitHalfRad = Math.atan(Math.tan(baseHalfRad) / Math.max(0.58, aspect));
  return Math.min(54, THREE.MathUtils.radToDeg(portraitHalfRad * 2));
}

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/** iPhone / iPad (incl. iPadOS "desktop" UA) / Android phones & tablets → mobile GPU budget. */
function detectIsIPhoneSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  // iPadOS 13+ reports a Mac UA; it is the only "Macintosh" with a multi-touch screen.
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
}

/** Optional `?gfx=high|low` URL override (testing / user preference). */
function readGfxOverride(): 'high' | 'low' | null {
  if (typeof window === 'undefined') return null;
  const v = new URLSearchParams(window.location.search).get('gfx');
  return v === 'high' || v === 'low' ? v : null;
}

function createRadialShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 58);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
  grad.addColorStop(0.5, 'rgba(0, 0, 0, 0.44)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

// Pre-allocated scratch math objects for zero-GC render loop
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();

interface RemoteTargetState {
  active: boolean;
  phase: ShakerPhase;
  plateX: number;
  plateY: number;
  plateZ: number;
  dice: Array<{ p: THREE.Vector3; q: THREE.Quaternion; v: THREE.Vector3 }>;
  /** Previous closing speed for die pairs (0-1, 0-2, 1-2). */
  pairClosing: [number, number, number];
  lastPoseAt: number;
}

const PAIRS: ReadonlyArray<[number, number]> = [
  [0, 1],
  [0, 2],
  [1, 2],
];
const _dp = new THREE.Vector3();
const _dv = new THREE.Vector3();
const _nv = new THREE.Vector3();

export const SicBoDomeCanvas = forwardRef<SicBoDomeHandle, SicBoDomeCanvasProps>(
  function SicBoDomeCanvas(
    { cameraPreset, coverMode, remoteSynced = false, suspended = false, audio, onPhaseChange, onSettled, onDiceLivePreview },
    ref,
  ) {
    const mountRef = useRef<HTMLDivElement | null>(null);

    const callbacksRef = useRef({
      onPhaseChange,
      onSettled,
      onDiceLivePreview,
      audio,
    });
    callbacksRef.current = { onPhaseChange, onSettled, onDiceLivePreview, audio };

    const coverModeRef = useRef(coverMode);
    coverModeRef.current = coverMode;

    const remoteSyncedRef = useRef(remoteSynced);
    remoteSyncedRef.current = remoteSynced;

    const suspendedRef = useRef(suspended);
    suspendedRef.current = suspended;

    const remoteTargetRef = useRef<RemoteTargetState>({
      active: false,
      phase: 'idle',
      plateX: 0,
      plateY: 0,
      plateZ: 0,
      dice: INITIAL_DIE_OFFSETS.map(
        ([x, y, z]) => ({ p: new THREE.Vector3(x, y, z), q: new THREE.Quaternion(), v: new THREE.Vector3() }),
      ),
      pairClosing: [0, 0, 0],
      lastPoseAt: 0,
    });

    const physicsRef = useRef<SicBoPhysicsWorld | null>(null);
    const requestWakeRef = useRef<() => void>(() => {});
    useEffect(() => {
      if (!suspended) requestWakeRef.current();
    }, [suspended]);
    const cameraPresetTargetRef = useRef<{
      active: boolean;
      preset: CameraPreset;
    }>({ active: false, preset: cameraPreset });

    useImperativeHandle(ref, () => ({
      triggerShake: (durationSec = 1.9) => {
        const physics = physicsRef.current;
        if (!physics) return;
        callbacksRef.current.audio.unlock();
        callbacksRef.current.audio.startMotor();
        physics.startShake(durationSec);
        callbacksRef.current.onPhaseChange('shaking');
        requestWakeRef.current();
      },
      beginHoldShake: () => {
        const physics = physicsRef.current;
        if (!physics) return;
        callbacksRef.current.audio.unlock();
        callbacksRef.current.audio.startMotor();
        physics.beginHoldShake();
        callbacksRef.current.onPhaseChange('shaking');
        requestWakeRef.current();
      },
      endHoldShake: () => {
        const physics = physicsRef.current;
        if (!physics) return;
        physics.releaseHoldShake(1.15);
        requestWakeRef.current();
      },
      applyRemotePose: (nextPhase: ShakerPhase, pose: PhysicsPoseSnapshot) => {
        const rt = remoteTargetRef.current;
        const wasPhase = rt.phase;
        const wasActive = rt.active;
        rt.active = true;
        rt.phase = nextPhase;
        rt.plateX = pose.plateX ?? 0;
        rt.plateY = pose.plateY;
        rt.plateZ = pose.plateZ ?? 0;

        if (nextPhase === 'shaking' && wasPhase !== 'shaking') {
          callbacksRef.current.audio.startMotor();
        } else if (nextPhase !== 'shaking' && wasPhase === 'shaking') {
          callbacksRef.current.audio.stopMotor();
        }

        const audio = callbacksRef.current.audio;
        if (wasActive && nextPhase === 'settling' && wasPhase === 'shaking') {
          // Motor off → dice drop and roll out: one short roll per round.
          audio.playSettleRoll();
        }

        // Collision sounds inferred from pose deltas (server keyframes at ~30 Hz): a hit is a
        // sharp reversal of the approach velocity, not mere proximity.
        const nowMs = performance.now();
        const dtSec = rt.lastPoseAt > 0 ? (nowMs - rt.lastPoseAt) / 1000 : 0;
        rt.lastPoseAt = nowMs;
        const moving = nextPhase === 'shaking' || nextPhase === 'settling';
        const inferHits = wasActive && moving && dtSec > 0.012 && dtSec < 0.12;

        for (let i = 0; i < 3; i++) {
          const d = pose.dice[i];
          const die = rt.dice[i];
          _nv.set(d.p[0], d.p[1], d.p[2]);
          if (inferHits) {
            const vNew = _dp.subVectors(_nv, die.p).divideScalar(dtSec);
            // Felt pad: falling die stops/bounces near the pad.
            if (die.v.y < -0.9 && vNew.y > -0.15 && d.p[1] < rt.plateY + DIE_HALF + 0.14) {
              audio.playDiceHitPlate(Math.abs(die.v.y) * 1.1);
            }
            // Glass wall: outward radial speed reverses near the wall.
            const r = Math.hypot(d.p[0], d.p[2]);
            if (r > DOME_INNER_RADIUS - DIE_SIZE * 1.15 && r > 0.001) {
              const ux = d.p[0] / r;
              const uz = d.p[2] / r;
              const vrPrev = die.v.x * ux + die.v.z * uz;
              const vrNow = vNew.x * ux + vNew.z * uz;
              if (vrPrev > 0.8 && vrNow < 0.15) audio.playDiceHitGlass(vrPrev * 1.2);
            }
            die.v.copy(vNew);
          } else {
            die.v.set(0, 0, 0);
          }
          die.p.copy(_nv);
          die.q.set(d.q[0], d.q[1], d.q[2], d.q[3]);
        }

        // Dice ↔ dice: closing speed collapses while the pair is in contact range.
        for (let k = 0; k < PAIRS.length; k++) {
          const [a, b] = PAIRS[k];
          const A = rt.dice[a];
          const B = rt.dice[b];
          _dp.subVectors(B.p, A.p);
          const dist = _dp.length();
          _dv.subVectors(B.v, A.v);
          const closing = dist > 1e-4 ? -_dv.dot(_dp) / dist : 0;
          if (inferHits && dist < DIE_SIZE * 1.3 && rt.pairClosing[k] > 0.8 && closing < 0.2) {
            audio.playDiceHitDice(rt.pairClosing[k] * 1.2);
          }
          rt.pairClosing[k] = inferHits ? closing : 0;
        }

        requestWakeRef.current();
      },
      setCameraPreset: (preset: CameraPreset) => {
        cameraPresetTargetRef.current = { active: true, preset };
        requestWakeRef.current();
      },
    }));

    useEffect(() => {
      cameraPresetTargetRef.current = { active: true, preset: cameraPreset };
      requestWakeRef.current();
    }, [cameraPreset]);

    useEffect(() => {
      requestWakeRef.current();
    }, [coverMode]);

    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const gfxOverride = readGfxOverride();
      const isSoftwareGl = gfxOverride === 'high' ? false : detectSoftwareWebGL();
      const isIPhone = gfxOverride === 'high' ? false : detectIsIPhoneSafari();
      const isLowTier = gfxOverride === 'low' || isSoftwareGl || isIPhone;

      const width = container.clientWidth || 1280;
      const height = container.clientHeight || 520;
      const dpr = isSoftwareGl
        ? 1
        : isIPhone
          ? Math.min(window.devicePixelRatio || 1, 1.5)
          : Math.min(window.devicePixelRatio || 1, 2);

      const renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.98;
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height);
      renderer.shadowMap.enabled = !isSoftwareGl;
      renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoft was removed in three r18x

      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      container.appendChild(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x05100c);
      scene.fog = new THREE.FogExp2(0x05100c, 0.02);

      // Immediate RoomEnvironment fallback, asynchronously upgraded to 2K indoor HDRI via HDRLoader+PMREM
      const fallbackPmrem = new THREE.PMREMGenerator(renderer);
      let currentEnvTex: THREE.Texture | null = fallbackPmrem.fromScene(
        new RoomEnvironment(),
        0.04,
      ).texture;
      scene.environment = currentEnvTex;
      fallbackPmrem.dispose();

      let disposed = false;
      const hdrLoader = new HDRLoader();
      hdrLoader.load(
        `${import.meta.env.BASE_URL}hdr/casino_studio_2k.hdr`,
        (hdrTex) => {
          if (disposed) {
            hdrTex.dispose();
            return;
          }
          const pmrem = new THREE.PMREMGenerator(renderer);
          pmrem.compileEquirectangularShader();
          const envRT = pmrem.fromEquirectangular(hdrTex);
          const nextEnvTex = envRT.texture;
          if (currentEnvTex) currentEnvTex.dispose();
          currentEnvTex = nextEnvTex;
          scene.environment = nextEnvTex;
          hdrTex.dispose();
          pmrem.dispose();
          requestWakeRef.current();
        },
        undefined,
        () => {
          // Keep RoomEnvironment fallback silently if HDR fails to load
        },
      );

      const camera = new THREE.PerspectiveCamera(
        computeResponsiveFov(width, height),
        width / height,
        0.1,
        80,
      );
      const initialPreset = CAMERA_PRESETS[cameraPresetTargetRef.current.preset];
      camera.position.set(...initialPreset.pos);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(...initialPreset.target);
      controls.enablePan = false;
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.08;
      controls.minDistance = 2.1;
      controls.maxDistance = 10.5;
      controls.minPolarAngle = 0.16;
      controls.maxPolarAngle = Math.PI * 0.46;
      controls.update();

      // Lighting rig (calmer HemisphereLight 0.35 + directional key/rim + desktop softboxes)
      const hemiLight = new THREE.HemisphereLight(0xd8e8ff, 0x26140b, 0.35);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xfff1d6, 2.15);
      keyLight.position.set(4.5, 9.5, 4.2);
      keyLight.castShadow = !isSoftwareGl;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 22;
      // Tighter frustum → crisper shadows for the smaller dice at the same map size.
      keyLight.shadow.camera.left = -3.2;
      keyLight.shadow.camera.right = 3.2;
      keyLight.shadow.camera.top = 3.2;
      keyLight.shadow.camera.bottom = -3.2;
      keyLight.shadow.radius = 3;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0xffe0a6, 1.15);
      rimLight.position.set(-4.5, 5.2, -5.0);
      scene.add(rimLight);

      if (!isLowTier) {
        RectAreaLightUniformsLib.init();
        const softboxA = new THREE.RectAreaLight(0xfff5e4, 4.2, 3.2, 1.4);
        softboxA.position.set(3.2, 4.6, 2.5);
        softboxA.lookAt(0, 1.4, 0);
        scene.add(softboxA);

        const softboxB = new THREE.RectAreaLight(0xdbeafe, 2.4, 2.8, 1.2);
        softboxB.position.set(-3.4, 4.0, -2.0);
        softboxB.lookAt(0, 1.4, 0);
        scene.add(softboxB);
      }

      const maxAniso = renderer.capabilities.getMaxAnisotropy();

      // Procedural textures
      const feltTex = createFeltTextures(maxAniso);
      const padTex = createShakerPadTextures(maxAniso);
      const woodTex = createMahoganyTexture(maxAniso);
      const diceMatSet = createCasinoDiceMaterials(maxAniso);
      const shadowTex = createRadialShadowTexture();

      // 1. Casino Table Surface (MeshPhysicalMaterial + Velvet Felt Sheen) & Gold Inlay
      const tableGeo = new THREE.CircleGeometry(68, 64);
      const tableMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: feltTex.map,
        bumpMap: feltTex.bumpMap,
        bumpScale: 0.012,
        roughness: 0.92,
        metalness: 0.0,
        sheen: 0.45,
        sheenColor: new THREE.Color(0x1a5c3a),
        sheenRoughness: 0.85,
        envMapIntensity: 0.22,
      });
      const tableMesh = new THREE.Mesh(tableGeo, tableMat);
      tableMesh.rotation.x = -Math.PI / 2;
      tableMesh.position.y = -0.38;
      tableMesh.receiveShadow = true;
      scene.add(tableMesh);

      const tableInlayGeo = new THREE.RingGeometry(3.02, 3.07, 72);
      const tableInlayMat = new THREE.MeshStandardMaterial({
        color: 0xd4af37,
        metalness: 0.7,
        roughness: 0.35,
        transparent: true,
        opacity: 0.55,
      });
      const tableInlayMesh = new THREE.Mesh(tableInlayGeo, tableInlayMat);
      tableInlayMesh.rotation.x = -Math.PI / 2;
      tableInlayMesh.position.y = -0.368;
      scene.add(tableInlayMesh);

      const railGeo = new THREE.TorusGeometry(9.2, 0.38, 20, 72);
      const railMat = new THREE.MeshStandardMaterial({
        color: 0x1a0e0a,
        roughness: 0.42,
        metalness: 0.06,
      });
      const railMesh = new THREE.Mesh(railGeo, railMat);
      railMesh.rotation.x = Math.PI / 2;
      railMesh.position.y = -0.24;
      scene.add(railMesh);

      // 2. Composite Shaker Apparatus Group
      const shakerGroup = new THREE.Group();
      scene.add(shakerGroup);

      const mahoganyMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: woodTex,
        roughness: 0.32,
        metalness: 0.04,
        clearcoat: 0.65,
        clearcoatRoughness: 0.18,
      });

      const brushedBrassMat = new THREE.MeshPhysicalMaterial({
        color: 0xd9b252,
        metalness: 0.94,
        roughness: 0.22,
        anisotropy: 0.75,
        clearcoat: 0.3,
      });

      const darkRubberMat = new THREE.MeshStandardMaterial({
        color: 0x141416,
        roughness: 0.78,
        metalness: 0.1,
      });

      // Part A: Stepped Mahogany Pedestal Base
      const pedestalPoints = [
        new THREE.Vector2(2.05, -0.38),
        new THREE.Vector2(2.68, -0.38),
        new THREE.Vector2(2.68, -0.30),
        new THREE.Vector2(2.56, -0.25),
        new THREE.Vector2(2.48, -0.14),
        new THREE.Vector2(2.38, -0.05),
        new THREE.Vector2(2.04, -0.05),
        new THREE.Vector2(2.04, -0.38),
      ];
      const pedestalGeo = new THREE.LatheGeometry(pedestalPoints, 64);
      const pedestalMesh = new THREE.Mesh(pedestalGeo, mahoganyMat);
      pedestalMesh.castShadow = true;
      pedestalMesh.receiveShadow = true;
      shakerGroup.add(pedestalMesh);

      // Part B: Lower Gold Trim Ring
      const lowerTrimGeo = new THREE.TorusGeometry(2.55, 0.045, 16, 64);
      const lowerTrimMesh = new THREE.Mesh(lowerTrimGeo, brushedBrassMat);
      lowerTrimMesh.rotation.x = Math.PI / 2;
      lowerTrimMesh.position.y = -0.24;
      shakerGroup.add(lowerTrimMesh);

      // Part C: Upper Brushed Brass Retaining Collar
      const collarPoints = [
        new THREE.Vector2(2.01, -0.06),
        new THREE.Vector2(2.34, -0.06),
        new THREE.Vector2(2.34, 0.06),
        new THREE.Vector2(2.24, 0.14),
        new THREE.Vector2(2.11, 0.14),
        new THREE.Vector2(2.09, 0.02),
        new THREE.Vector2(2.01, 0.02),
      ];
      const collarGeo = new THREE.LatheGeometry(collarPoints, 64);
      const collarMesh = new THREE.Mesh(collarGeo, brushedBrassMat);
      collarMesh.castShadow = true;
      collarMesh.receiveShadow = true;
      shakerGroup.add(collarMesh);

      // Part D: Instanced Brass Flange Bolts (24 rivets)
      const boltCount = 24;
      const boltGeo = new THREE.CylinderGeometry(0.032, 0.036, 0.04, 12);
      const boltsMesh = new THREE.InstancedMesh(boltGeo, brushedBrassMat, boltCount);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < boltCount; i++) {
        const a = (i / boltCount) * Math.PI * 2;
        dummy.position.set(Math.cos(a) * 2.26, 0.085, Math.sin(a) * 2.26);
        dummy.rotation.set(0, -a, 0);
        dummy.updateMatrix();
        boltsMesh.setMatrixAt(i, dummy.matrix);
      }
      boltsMesh.instanceMatrix.needsUpdate = true;
      boltsMesh.computeBoundingSphere();
      shakerGroup.add(boltsMesh);

      // Part E: Shock-absorber dark rubber gasket ring inside collar
      const gasketGeo = new THREE.TorusGeometry(2.01, 0.035, 12, 64);
      const gasketMesh = new THREE.Mesh(gasketGeo, darkRubberMat);
      gasketMesh.rotation.x = Math.PI / 2;
      gasketMesh.position.y = 0.01;
      shakerGroup.add(gasketMesh);

      // Part F: Vibrating Crimson Velvet Shaker Pad Plate (MeshPhysicalMaterial + velvet sheen)
      const padGroup = new THREE.Group();
      const padDiscGeo = new THREE.CylinderGeometry(1.99, 1.99, 0.12, 64);
      const padSideMat = new THREE.MeshStandardMaterial({
        color: 0xb88f36,
        metalness: 0.85,
        roughness: 0.3,
      });
      const padTopMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: padTex.map,
        bumpMap: padTex.bumpMap,
        bumpScale: 0.014,
        roughness: 0.88,
        metalness: 0.02,
        sheen: 0.9,
        sheenColor: new THREE.Color(0xff7486),
        sheenRoughness: 0.72,
        envMapIntensity: 0.25,
      });
      const padMesh = new THREE.Mesh(padDiscGeo, [padSideMat, padTopMat, padSideMat]);
      padMesh.position.y = -0.06;
      padMesh.receiveShadow = true;
      padGroup.add(padMesh);
      shakerGroup.add(padGroup);

      // Part G: Thick-Walled Optical Borosilicate Glass Bell Dome (Double-Walled LatheGeometry)
      const rIn = DOME_INNER_RADIUS + 0.02;
      const rOut = rIn + 0.065;
      const domeArcSteps = 24;
      const domeProfile: THREE.Vector2[] = [];

      // Bottom rim -> outer cylinder -> outer hemisphere -> apex -> inner hemisphere -> inner cylinder -> close
      domeProfile.push(new THREE.Vector2(rIn, 0.02));
      domeProfile.push(new THREE.Vector2(rOut, 0.02));
      domeProfile.push(new THREE.Vector2(rOut, DOME_CYL_HEIGHT));
      for (let i = 1; i <= domeArcSteps; i++) {
        const theta = (i / domeArcSteps) * (Math.PI / 2);
        const r = Math.max(0.001, Math.cos(theta) * rOut);
        const y = DOME_CYL_HEIGHT + Math.sin(theta) * rOut;
        domeProfile.push(new THREE.Vector2(r, y));
      }
      for (let i = domeArcSteps; i >= 1; i--) {
        const theta = (i / domeArcSteps) * (Math.PI / 2);
        const r = Math.max(0.001, Math.cos(theta) * rIn);
        const y = DOME_CYL_HEIGHT + Math.sin(theta) * rIn;
        domeProfile.push(new THREE.Vector2(r, y));
      }
      domeProfile.push(new THREE.Vector2(rIn, DOME_CYL_HEIGHT));
      domeProfile.push(new THREE.Vector2(rIn, 0.02));

      const domeGeo = new THREE.LatheGeometry(domeProfile, 64);
      domeGeo.computeVertexNormals();

      const glassMat = isLowTier
        ? (() => {
            const fallbackGlass = new THREE.MeshPhysicalMaterial({
              color: 0xffffff,
              metalness: 0.0,
              roughness: 0.05,
              transmission: 0,
              transparent: true,
              opacity: 0.015,
              clearcoat: 0.5,
              clearcoatRoughness: 0.04,
              reflectivity: 0.65,
              envMapIntensity: 1.2,
              depthWrite: false,
            });
            fallbackGlass.onBeforeCompile = (shader) => {
              shader.fragmentShader = shader.fragmentShader.replace(
                '#include <dithering_fragment>',
                `
                vec3 viewDir = normalize(vViewPosition);
                float ndotv = clamp(abs(dot(normalize(normal), viewDir)), 0.0, 1.0);
                float rim = pow(1.0 - ndotv, 4.2);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.92, 0.97, 1.0), rim * 0.85);
                gl_FragColor.a = clamp(0.015 + rim * 0.48, 0.015, 0.52);
                #include <dithering_fragment>
                `,
              );
            };
            return fallbackGlass;
          })()
        : new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            metalness: 0.0,
            roughness: 0.03,
            transmission: 1.0,
            thickness: 0.07,
            ior: 1.5,
            clearcoat: 1.0,
            clearcoatRoughness: 0.03,
            opacity: 1.0,
            transparent: false,
            envMapIntensity: 1.2,
            attenuationColor: new THREE.Color(0xf0f7ff),
            attenuationDistance: 2.0,
            depthWrite: true,
          });

      const domeMesh = new THREE.Mesh(domeGeo, glassMat);
      domeMesh.castShadow = false;
      domeMesh.receiveShadow = false;
      domeMesh.renderOrder = 10;
      shakerGroup.add(domeMesh);

      // Crown collar seating the brass finial directly onto the glass apex
      const crownSeatGeo = new THREE.TorusGeometry(0.45, 0.024, 12, 48);
      const crownSeatMesh = new THREE.Mesh(crownSeatGeo, brushedBrassMat);
      crownSeatMesh.rotation.x = Math.PI / 2;
      crownSeatMesh.position.y = DOME_CYL_HEIGHT + rOut - 0.04;
      shakerGroup.add(crownSeatMesh);

      // Part H: Top Brass Crown Finial & Handle
      const apexY = DOME_CYL_HEIGHT + rOut + 0.01;
      const finialPoints = [
        new THREE.Vector2(0.0, apexY - 0.06),
        new THREE.Vector2(0.46, apexY - 0.06),
        new THREE.Vector2(0.44, apexY + 0.02),
        new THREE.Vector2(0.24, apexY + 0.07),
        new THREE.Vector2(0.14, apexY + 0.16),
        new THREE.Vector2(0.28, apexY + 0.28),
        new THREE.Vector2(0.24, apexY + 0.42),
        new THREE.Vector2(0.0, apexY + 0.46),
      ];
      const finialGeo = new THREE.LatheGeometry(finialPoints, 40);
      const finialMesh = new THREE.Mesh(finialGeo, brushedBrassMat);
      finialMesh.castShadow = true;
      shakerGroup.add(finialMesh);

      // Part I: Optional Retractable Pro Cloche Cover (stays lowered through shaking & settling; lifts after settled)
      const coverProfile: THREE.Vector2[] = [];
      coverProfile.push(new THREE.Vector2(2.17, 0.04));
      coverProfile.push(new THREE.Vector2(2.17, DOME_CYL_HEIGHT));
      for (let i = 1; i <= 18; i++) {
        const theta = (i / 18) * (Math.PI / 2);
        coverProfile.push(
          new THREE.Vector2(
            Math.max(0.001, Math.cos(theta) * 2.17),
            DOME_CYL_HEIGHT + Math.sin(theta) * 2.17,
          ),
        );
      }
      const coverGeo = new THREE.LatheGeometry(coverProfile, 48);
      const coverMat = new THREE.MeshPhysicalMaterial({
        color: 0x101318,
        metalness: 0.35,
        roughness: 0.28,
        clearcoat: 0.85,
        clearcoatRoughness: 0.15,
        side: THREE.DoubleSide,
      });
      const coverMesh = new THREE.Mesh(coverGeo, coverMat);
      const coverRimGeo = new THREE.TorusGeometry(2.17, 0.04, 12, 48);
      const coverRim = new THREE.Mesh(coverRimGeo, brushedBrassMat);
      coverRim.rotation.x = Math.PI / 2;
      coverRim.position.y = 0.04;
      const coverGroup = new THREE.Group();
      coverGroup.add(coverMesh, coverRim);
      coverGroup.position.y = 7.5;
      coverGroup.visible = false;
      shakerGroup.add(coverGroup);

      // 3. Three Precision Casino Dice (0.65, 8 segments, 0.0375 radius) + Contact Shadows
      const dieGeo = new RoundedBoxGeometry(
        DIE_SIZE,
        DIE_SIZE,
        DIE_SIZE,
        8,
        DIE_CORNER_RADIUS,
      );
      const shadowGeo = new THREE.CircleGeometry(DIE_SIZE * 0.58, 28);
      const shadowMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      });

      const dieMeshes: THREE.Mesh[] = [];
      const dieShadows: THREE.Mesh[] = [];
      for (let i = 0; i < 3; i++) {
        const mesh = new THREE.Mesh(dieGeo, diceMatSet.materials);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.renderOrder = 2;
        scene.add(mesh);
        dieMeshes.push(mesh);

        const sMesh = new THREE.Mesh(shadowGeo, shadowMat.clone());
        sMesh.rotation.x = -Math.PI / 2;
        sMesh.position.y = 0.006;
        sMesh.renderOrder = 1;
        scene.add(sMesh);
        dieShadows.push(sMesh);
      }

      // 4. Desktop-Only Post-Processing (EffectComposer + SSAOPass + Subtle UnrealBloomPass + OutputPass)
      let composer: EffectComposer | null = null;
      let ssaoPass: SSAOPass | null = null;
      let bloomPass: UnrealBloomPass | null = null;
      let renderPass: RenderPass | null = null;
      let outputPass: OutputPass | null = null;

      if (!isLowTier) {
        composer = new EffectComposer(renderer);
        composer.setPixelRatio(dpr);
        composer.setSize(width, height);

        renderPass = new RenderPass(scene, camera);
        composer.addPass(renderPass);

        ssaoPass = new SSAOPass(scene, camera, width, height);
        ssaoPass.kernelRadius = 0.5; // scaled with the 0.65 dice
        ssaoPass.minDistance = 0.001;
        ssaoPass.maxDistance = 0.10;
        composer.addPass(ssaoPass);

        bloomPass = new UnrealBloomPass(
          new THREE.Vector2(width, height),
          0.1,
          0.3,
          0.92,
        );
        composer.addPass(bloomPass);

        outputPass = new OutputPass();
        composer.addPass(outputPass);
      }

      // 5. Local Physics Fallback World (when remoteSynced is false)
      let prevPhase: ShakerPhase = 'idle';
      const physics = new SicBoPhysicsWorld({
        onDiceHitDice: (speed) => callbacksRef.current.audio.playDiceHitDice(speed),
        onDiceHitPlate: (speed) => callbacksRef.current.audio.playDiceHitPlate(speed),
        onDiceHitGlass: (speed) => callbacksRef.current.audio.playDiceHitGlass(speed),
        onSettled: (dice) => {
          callbacksRef.current.audio.stopMotor();
          callbacksRef.current.onPhaseChange('settled');
          callbacksRef.current.onSettled(dice);
        },
      });
      physicsRef.current = physics;

      const syncTransforms = (dt: number) => {
        const useRemote = remoteSyncedRef.current && remoteTargetRef.current.active;
        if (useRemote) {
          const rt = remoteTargetRef.current;
          const snapExact = rt.phase === 'idle' || rt.phase === 'settled';
          const alpha = snapExact ? 1 : 1 - Math.exp(-26 * Math.max(dt, 0.008));
          if (snapExact) {
            padGroup.position.set(rt.plateX, rt.plateY, rt.plateZ);
          } else {
            padGroup.position.x = THREE.MathUtils.lerp(padGroup.position.x, rt.plateX, alpha);
            padGroup.position.y = THREE.MathUtils.lerp(padGroup.position.y, rt.plateY, alpha);
            padGroup.position.z = THREE.MathUtils.lerp(padGroup.position.z, rt.plateZ, alpha);
          }

          let maxDelta = Math.abs(padGroup.position.y - rt.plateY);
          for (let i = 0; i < 3; i++) {
            const targetDie = rt.dice[i];
            const m = dieMeshes[i];
            if (snapExact) {
              m.position.copy(targetDie.p);
              m.quaternion.copy(targetDie.q);
            } else {
              m.position.lerp(targetDie.p, alpha);
              m.quaternion.slerp(targetDie.q, alpha);
            }
            maxDelta = Math.max(maxDelta, m.position.distanceTo(targetDie.p));

            const sm = dieShadows[i];
            const heightAbovePad = Math.max(0, m.position.y - DIE_HALF - padGroup.position.y);
            const scale = Math.max(0.35, 0.94 - heightAbovePad * 0.25);
            sm.position.set(m.position.x, padGroup.position.y + 0.007, m.position.z);
            sm.scale.setScalar(scale);
            (sm.material as THREE.MeshBasicMaterial).opacity = Math.max(
              0.14,
              0.8 - heightAbovePad * 0.26,
            );
          }
          return maxDelta;
        }

        padGroup.position.set(physics.plateX, physics.plateY, physics.plateZ);
        for (let i = 0; i < 3; i++) {
          const b = physics.diceBodies[i];
          const m = dieMeshes[i];
          m.position.set(b.position.x, b.position.y, b.position.z);
          m.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);

          const sm = dieShadows[i];
          const heightAbovePad = Math.max(0, b.position.y - DIE_HALF - physics.plateY);
          const scale = Math.max(0.35, 0.94 - heightAbovePad * 0.25);
          sm.position.set(b.position.x, physics.plateY + 0.007, b.position.z);
          sm.scale.setScalar(scale);
          (sm.material as THREE.MeshBasicMaterial).opacity = Math.max(
            0.14,
            0.8 - heightAbovePad * 0.26,
          );
        }
        return 0;
      };
      syncTransforms(0.016);

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      const renderScene = () => {
        if (composer) {
          composer.render();
        } else {
          renderer.render(scene, camera);
        }
      };

      // 6. Render Loop
      let frameId = 0;
      let loopRunning = false;
      let lastTime = performance.now();
      let livePreviewTimer = 0;
      let coverY = 7.5;
      let localAcc = 0;
      let shakeEnv = 0;

      const afterDraw = (cb: () => void) => {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (!gl || typeof gl.fenceSync !== 'function') {
          frameId = window.setTimeout(cb, 80);
          return;
        }
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) return;
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      };

      const stepFrame = () => {
        if (disposed) return;
        if (suspendedRef.current) {
          loopRunning = false;
          return;
        }
        const now = performance.now();
        const frameDt = Math.min((now - lastTime) / 1000, 0.25);
        lastTime = now;

        const useRemote = remoteSyncedRef.current && remoteTargetRef.current.active;
        const activePhase = useRemote ? remoteTargetRef.current.phase : physics.phase;

        if (!useRemote) {
          // Same fixed 1/60 s step as the authoritative server.
          const fixedStep = 1 / 60;
          localAcc = Math.min(localAcc + frameDt, fixedStep * 8);
          while (localAcc >= fixedStep) {
            physics.step(fixedStep);
            localAcc -= fixedStep;
          }

          if (physics.phase !== prevPhase) {
            if (prevPhase === 'shaking' && physics.phase !== 'shaking') {
              callbacksRef.current.audio.stopMotor();
              if (physics.phase === 'settling') callbacksRef.current.audio.playSettleRoll();
            }
            prevPhase = physics.phase;
            callbacksRef.current.onPhaseChange(physics.phase);
          }

          if (physics.phase === 'shaking' || physics.phase === 'settling') {
            livePreviewTimer += frameDt;
            if (livePreviewTimer >= 0.1) {
              livePreviewTimer = 0;
              callbacksRef.current.onDiceLivePreview?.(physics.getCurrentFaces());
            }
          }
        }

        // Shaker loop gain follows the actual plate vibration (peak envelope of pad motion).
        if (activePhase === 'shaking') {
          const amp = Math.hypot(padGroup.position.y, padGroup.position.x * 0.6, padGroup.position.z * 0.6);
          shakeEnv = Math.max(amp / 0.07, shakeEnv * Math.exp(-frameDt / 0.16));
          callbacksRef.current.audio.setShakeIntensity(Math.min(1, shakeEnv));
        } else {
          shakeEnv = 0;
        }

        // Cover remains lowered through shaking AND settling, only lifting after settled
        const wantCovered =
          coverModeRef.current &&
          (activePhase === 'shaking' || activePhase === 'settling');
        const targetCoverY = wantCovered ? 0 : 7.5;
        coverY = THREE.MathUtils.damp(coverY, targetCoverY, 9.5, frameDt);
        coverGroup.position.y = coverY;
        coverGroup.visible = coverY < 7.2;

        if (cameraPresetTargetRef.current.active) {
          const presetData = CAMERA_PRESETS[cameraPresetTargetRef.current.preset];
          _camGoalPos.set(...presetData.pos);
          _camGoalTarget.set(...presetData.target);
          const alpha = 1 - Math.exp(-7.5 * frameDt);
          camera.position.lerp(_camGoalPos, alpha);
          controls.target.lerp(_camGoalTarget, alpha);
          if (
            camera.position.distanceTo(_camGoalPos) < 0.02 &&
            controls.target.distanceTo(_camGoalTarget) < 0.02
          ) {
            camera.position.copy(_camGoalPos);
            controls.target.copy(_camGoalTarget);
            cameraPresetTargetRef.current.active = false;
          }
        }

        const controlsChanged = controls.update();
        const remoteDelta = syncTransforms(frameDt);
        renderScene();

        const needsContinuous =
          activePhase === 'shaking' ||
          activePhase === 'settling' ||
          remoteDelta > 0.004 ||
          cameraPresetTargetRef.current.active ||
          Math.abs(coverY - targetCoverY) > 0.03 ||
          Boolean(controlsChanged);

        if (needsContinuous) {
          if (isSoftwareGl) {
            afterDraw(stepFrame);
          } else {
            frameId = requestAnimationFrame(stepFrame);
          }
        } else {
          loopRunning = false;
        }
      };

      const wakeLoop = () => {
        if (disposed || loopRunning || suspendedRef.current) return;
        loopRunning = true;
        lastTime = performance.now();
        if (isSoftwareGl) {
          frameId = window.setTimeout(stepFrame, 16);
        } else {
          frameId = requestAnimationFrame(stepFrame);
        }
      };
      requestWakeRef.current = wakeLoop;

      const handleControlStart = () => {
        cameraPresetTargetRef.current.active = false;
        wakeLoop();
      };
      const handleControlChange = () => {
        wakeLoop();
      };
      controls.addEventListener('start', handleControlStart);
      controls.addEventListener('change', handleControlChange);

      const resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const w = Math.max(100, entry.contentRect.width);
        const h = Math.max(100, entry.contentRect.height);
        camera.aspect = w / h;
        camera.fov = computeResponsiveFov(w, h);
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        if (composer) {
          composer.setSize(w, h);
          ssaoPass?.setSize(w, h);
          bloomPass?.setSize(w, h);
        }
        wakeLoop();
      });
      resizeObserver.observe(container);

      renderScene();

      return () => {
        disposed = true;
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        resizeObserver.disconnect();
        controls.removeEventListener('start', handleControlStart);
        controls.removeEventListener('change', handleControlChange);
        controls.dispose();
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);

        composer?.dispose();
        ssaoPass?.dispose();
        bloomPass?.dispose();
        renderPass?.dispose();
        outputPass?.dispose();

        tableGeo.dispose();
        tableMat.dispose();
        tableInlayGeo.dispose();
        tableInlayMat.dispose();
        feltTex.map.dispose();
        feltTex.bumpMap.dispose();
        padTex.map.dispose();
        padTex.bumpMap.dispose();
        woodTex.dispose();
        shadowTex.dispose();
        diceMatSet.dispose();

        railGeo.dispose();
        railMat.dispose();
        pedestalGeo.dispose();
        mahoganyMat.dispose();
        lowerTrimGeo.dispose();
        collarGeo.dispose();
        brushedBrassMat.dispose();
        boltGeo.dispose();
        gasketGeo.dispose();
        darkRubberMat.dispose();
        padDiscGeo.dispose();
        padSideMat.dispose();
        padTopMat.dispose();
        domeGeo.dispose();
        glassMat.dispose();
        crownSeatGeo.dispose();
        finialGeo.dispose();
        coverGeo.dispose();
        coverMat.dispose();
        coverRimGeo.dispose();
        dieGeo.dispose();
        shadowGeo.dispose();
        shadowMat.dispose();
        dieShadows.forEach((s) => (s.material as THREE.Material).dispose());
        if (currentEnvTex) currentEnvTex.dispose();

        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }, []);

    return (
      <div
        ref={mountRef}
        data-testid="sicbo-3d-viewport"
        className="w-full h-full relative select-none cursor-grab active:cursor-grabbing"
      />
    );
  },
);
