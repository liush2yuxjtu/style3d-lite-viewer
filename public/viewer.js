import * as THREE from 'three';
import { OrbitControls } from '/vendor/OrbitControls.js';
import { GLTFLoader } from '/vendor/GLTFLoader.js';
import { OBJLoader } from '/vendor/OBJLoader.js';
import { GLTFExporter } from '/vendor/GLTFExporter.js';

const MM_TO_M = 0.001;
const MAX_EXTERNAL_FILE_BYTES = 128 * 1024 * 1024;
const MAX_ABS_COORD_MM = 1e7;

const SESSION_TOKEN = document.querySelector('meta[name="s3d-token"]')?.getAttribute('content') || '';

const PIECE_PALETTE = [
  0x6aa6ff, 0xf28b82, 0x7bd389, 0xf6c177, 0xc39eff,
  0x5fd4d4, 0xf497c6, 0xa8d672, 0xffa66b, 0x89b4fa,
  0xe5a4cb, 0x74c7ec, 0xf9e2af, 0x94e2d5, 0xcba6f7,
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (SESSION_TOKEN) headers.set('X-S3D-Token', SESSION_TOKEN);
  return fetch(url, { ...options, headers });
}

// DOM elements
const canvas = document.getElementById('viewport');
const webglErrorEl = document.getElementById('webgl-error');
const webglErrorMsgEl = document.getElementById('webgl-error-msg');
const fileSelect = document.getElementById('file-select');
const fileInput = document.getElementById('file-input');
const dropOverlay = document.getElementById('drop-overlay');
const toastEl = document.getElementById('status-toast');
const simBadgeEl = document.getElementById('sim-badge');
const garmentTitleEl = document.getElementById('garment-title');
const garmentMetaEl = document.getElementById('garment-meta');
const physicsSummaryEl = document.getElementById('physics-summary');
const physStatusTagEl = document.getElementById('phys-status-tag');
const legendCardEl = document.getElementById('legend-card');
const legendTitleEl = document.getElementById('legend-title');
const legendBarEl = document.getElementById('legend-bar');
const legendTicksEl = document.getElementById('legend-ticks');
const legendStatsEl = document.getElementById('legend-stats');
const pieceCountEl = document.getElementById('piece-count');
const pieceListEl = document.getElementById('piece-list');
const selectedPanelEl = document.getElementById('selected-panel');
const selectedInfoEl = document.getElementById('selected-info');
const slMorph = document.getElementById('sl-morph');
const valMorph = document.getElementById('val-morph');
const slExplode = document.getElementById('sl-explode');
const valExplode = document.getElementById('val-explode');
const slWind = document.getElementById('sl-wind');
const valWind = document.getElementById('val-wind');
const selLight = document.getElementById('sel-light');
const selColorway = document.getElementById('sel-colorway');
const colorwayWrap = document.getElementById('colorway-wrap');
const mParse = document.getElementById('m-parse');
const mTris = document.getElementById('m-tris');
const mRss = document.getElementById('m-rss');
const mFps = document.getElementById('m-fps');
const btnWire = document.getElementById('btn-wire');
const btnOutline = document.getElementById('btn-outline');
const btnAvatar = document.getElementById('btn-avatar');
const btnWind = document.getElementById('btn-wind');
const btnSpin = document.getElementById('btn-spin');

// Three.js renderer with graceful WebGL fallback
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
} catch (err) {
  webglErrorEl.classList.remove('hidden');
  webglErrorMsgEl.textContent = err?.message || 'Unable to initialize WebGL context.';
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(36, 1, 0.02, 40);
camera.position.set(0.35, 1.15, 2.1);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.target.set(0, 0.95, 0);
controls.minDistance = 0.12;
controls.maxDistance = 16;

function buildStudioEnv() {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x161922);
  const panels = [
    { pos: [0, 6, 0], rot: [Math.PI / 2, 0, 0], size: [8, 8], color: 0xffffff, intensity: 1.5 },
    { pos: [5, 2.5, 4], rot: [0, -Math.PI / 4, 0], size: [5, 5], color: 0xfff3e6, intensity: 1.8 },
    { pos: [-5, 2.0, -3], rot: [0, (3 * Math.PI) / 4, 0], size: [5, 5], color: 0xcce0ff, intensity: 1.4 },
    { pos: [0, 1.5, -5], rot: [0, 0, 0], size: [6, 4], color: 0xdbe8ff, intensity: 0.9 },
  ];
  for (const p of panels) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(p.size[0], p.size[1]),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(p.color).multiplyScalar(p.intensity), side: THREE.DoubleSide })
    );
    m.position.set(...p.pos);
    m.rotation.set(...p.rot);
    envScene.add(m);
  }
  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt.texture;
}
scene.environment = buildStudioEnv();

const hemiLight = new THREE.HemisphereLight(0xf2f6ff, 0x1b1e28, 0.55);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xfffaf2, 1.55);
keyLight.position.set(2.2, 3.6, 2.8);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 10;
const shadowD = 1.4;
keyLight.shadow.camera.left = -shadowD;
keyLight.shadow.camera.right = shadowD;
keyLight.shadow.camera.top = shadowD;
keyLight.shadow.camera.bottom = -shadowD;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xd4e5ff, 0.65);
fillLight.position.set(-2.5, 1.8, 1.5);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xbcd6ff, 0.85);
rimLight.position.set(-0.6, 2.5, -2.8);
scene.add(rimLight);

const floorGroup = new THREE.Group();
const grid = new THREE.GridHelper(3.0, 24, 0x2d3548, 0x1b202c);
grid.position.y = 0;
floorGroup.add(grid);
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(4, 4),
  new THREE.ShadowMaterial({ opacity: 0.28 })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.receiveShadow = true;
floorGroup.add(shadowPlane);
scene.add(floorGroup);

// Shared stage group keeps Garment + Avatar permanently aligned during Spin
const stageGroup = new THREE.Group();
stageGroup.name = 'Stage';
scene.add(stageGroup);

const garmentGroup = new THREE.Group();
garmentGroup.name = 'Garment';
stageGroup.add(garmentGroup);

const buttonsGroup = new THREE.Group();
buttonsGroup.name = 'Hardware';
garmentGroup.add(buttonsGroup);

const avatarGroup = new THREE.Group();
avatarGroup.name = 'Avatar';
avatarGroup.visible = false;
stageGroup.add(avatarGroup);

// State
let dracoModule = null;
let activeLoadToken = 0;
let activeAbortController = null;
let avatarInflightPromise = null;
let isExporting = false;
let currentFileId = null;
let currentMeta = null;
let hasExternalMesh = false;
let avatarLoadedForId = null;
let avatarBodyBVH = null; // Exact 3D Triangle BVH over ALL type===0 avatar body meshes
let shadeMode = 'textured';
let wireframeOn = false;
let outlinesOn = false;
let autoSpin = false;
let windPlayOn = false;
let windStrength = 0.35;
let prevWindSec = 0;
let windAccumSec = 0;
let morphFactor = 1.0;
let explodeFactor = 0.0;
let selectedPieceIdx = -1;
let garmentCenter = new THREE.Vector3(0, 0.9, 0);
let garmentSize = new THREE.Vector3(0.6, 0.8, 0.4);
let garmentMinY = 0;
let garmentMaxY = 1.5;

let pieceRecords = [];
let buttonRecords = [];
let zipperPatchRecords = [];
let zipperHwRecords = [];
let seamClusters = [];
let seamClustersBuilt = false;

let garmentDiag = {
  simStatus: 'unknown', // 'draped' | 'flat' | 'unknown'
  meanAbsStrainPct: 0,
  p95StrainPct: 0,
  maxStrainPct: 0,
  tensionPct: 0,
  meanCurvDeg: 0,
  sharpFoldPct: 0,
  airGapComputed: false,
  airGapMinMm: 0,
  airGapMedianMm: 0,
  airGapP95Mm: 0,
  airGapTightPct: 0,
  airGapPenPct: 0,
};

const textureCache = new Map();
const textureLoader = new THREE.TextureLoader();
const pokeImpulses = [];

window.__S3D_VIEWER__ = {
  getStats: () => ({
    fileId: currentFileId,
    garmentName: currentMeta?.garmentName || null,
    pieceCount: pieceRecords.length,
    buttonCount: buttonRecords.length,
    zipperPatchCount: zipperPatchRecords.length,
    zipperHwCount: zipperHwRecords.length,
    shadeMode,
    outlinesOn,
    windPlayOn,
    morphFactor,
    explodeFactor,
    diag: { ...garmentDiag },
    gpuTextures: renderer.info.memory.textures,
    gpuGeometries: renderer.info.memory.geometries,
  }),
  setShadeMode: (m) => setShadeMode(m),
  toggleAvatar: () => toggleAvatar(),
  setMorph: (pct) => {
    slMorph.value = String(pct);
    morphFactor = pct / 100;
    valMorph.textContent = `${pct}%`;
    updateMorphAndExplode();
  },
  setExplode: (pct) => {
    slExplode.value = String(pct);
    explodeFactor = pct / 100;
    valExplode.textContent = `${pct}%`;
    updateMorphAndExplode();
  },
  setCamera: (preset) => focusCameraOnBox(getActiveBoundingBox(), preset),
  loadById: (id) => loadById(id),
};

function showToast(msg, autoHideMs = 0) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(showToast._t);
  if (autoHideMs > 0) {
    showToast._t = setTimeout(() => toastEl.classList.add('hidden'), autoHideMs);
  }
}
function hideToast() {
  toastEl.classList.add('hidden');
}

function formatRss(rssMb) {
  return typeof rssMb === 'number' && Number.isFinite(rssMb) ? `${rssMb} MB` : 'N/A';
}

async function getDraco() {
  if (dracoModule) return dracoModule;
  const wasmRes = await fetch('/vendor/draco/draco_decoder.wasm');
  const wasmBinary = await wasmRes.arrayBuffer();
  dracoModule = await window.DracoDecoderModule({ wasmBinary });
  return dracoModule;
}

// P0 fix: safe Draco lifecycle — copy error before destroy, GetAttributeId(POSITION), check return & 3 components, finally cleanup
function decodeDracoPoints(draco, bytes, expectedCount) {
  const decoder = new draco.Decoder();
  const buf = new draco.DecoderBuffer();
  let geom = null;
  let arr = null;
  try {
    buf.Init(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes.byteLength);
    const gType = decoder.GetEncodedGeometryType(buf);
    let status;
    if (gType === draco.POINT_CLOUD) {
      geom = new draco.PointCloud();
      status = decoder.DecodeBufferToPointCloud(buf, geom);
    } else if (gType === draco.TRIANGULAR_MESH) {
      geom = new draco.Mesh();
      status = decoder.DecodeBufferToMesh(buf, geom);
    } else {
      throw new Error('Unsupported Draco geometry type');
    }
    if (!status.ok()) {
      const errMsg = status.error_msg();
      throw new Error('Draco decode failed: ' + errMsg);
    }
    const numPts = geom.num_points();
    if (expectedCount > 0 && numPts !== expectedCount) {
      throw new Error(`Draco point count mismatch (${numPts} != ${expectedCount})`);
    }
    const attrId = decoder.GetAttributeId(geom, draco.POSITION);
    const attr = attrId >= 0 ? decoder.GetAttribute(geom, attrId) : decoder.GetAttributeByUniqueId(geom, 0);
    if (!attr || attr.num_components() !== 3) {
      throw new Error('Draco POSITION attribute missing or invalid');
    }
    arr = new draco.DracoFloat32Array();
    const ok = decoder.GetAttributeFloatForAllPoints(geom, attr, arr);
    if (!ok || arr.size() !== numPts * 3) {
      throw new Error('Draco attribute extraction failed');
    }
    const out = new Float32Array(numPts * 3);
    for (let i = 0; i < numPts * 3; i++) {
      const val = arr.GetValue(i);
      if (!Number.isFinite(val) || Math.abs(val) > MAX_ABS_COORD_MM) {
        throw new Error('Non-finite or out-of-range Draco coordinate');
      }
      out[i] = val;
    }
    return out;
  } finally {
    if (arr) draco.destroy(arr);
    if (geom) draco.destroy(geom);
    draco.destroy(buf);
    draco.destroy(decoder);
  }
}

const texturePendingClones = new Map();

function getConfiguredTexture(fileId, texInfo, isSRGB) {
  if (!fileId || !texInfo?.name) return null;
  const key = `${fileId}::${texInfo.name}::${isSRGB ? 'srgb' : 'lin'}`;
  let base = textureCache.get(key);
  if (!base) {
    const tokQ = SESSION_TOKEN ? `&token=${encodeURIComponent(SESSION_TOKEN)}` : '';
    const url = `/api/tex?id=${encodeURIComponent(fileId)}&name=${encodeURIComponent(texInfo.name)}${tokQ}`;
    const clones = [];
    texturePendingClones.set(key, clones);
    base = textureLoader.load(url, () => {
      base.needsUpdate = true;
      const list = texturePendingClones.get(key);
      if (list) {
        for (const c of list) c.needsUpdate = true;
        texturePendingClones.delete(key);
      }
    });
    base.wrapS = THREE.RepeatWrapping;
    base.wrapT = THREE.RepeatWrapping;
    base.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    base.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    textureCache.set(key, base);
  }
  const tex = new THREE.Texture();
  tex.source = base.source;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = base.anisotropy;
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;

  const w = texInfo.width > 0.001 ? texInfo.width : 100.0;
  const h = texInfo.height > 0.001 ? texInfo.height : 100.0;
  const ox = texInfo.offset?.[0] || 0;
  const oy = texInfo.offset?.[1] || 0;
  const ang = ((texInfo.angle || 0) * Math.PI) / 180;
  const sx = texInfo.flipX ? -1 : 1;
  const sy = texInfo.flipY ? -1 : 1;

  tex.center.set(0, 0);
  tex.offset.set(ox, oy);
  tex.repeat.set(sx / w, sy / h);
  tex.rotation = ang;
  tex.matrixAutoUpdate = true;
  tex.updateMatrix();
  const img = base.image;
  const imgReady = Boolean(img && ('complete' in img ? (img.complete && img.naturalWidth > 0) : (img.width > 0)));
  if (imgReady) {
    tex.needsUpdate = true;
  } else {
    const list = texturePendingClones.get(key);
    if (list) list.push(tex);
  }
  return tex;
}

const TEX_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'displacementMap'];

function disposeMaterialClean(mat, disposedSet) {
  if (!mat) return;
  if (Array.isArray(mat)) {
    for (const m of mat) disposeMaterialClean(m, disposedSet);
    return;
  }
  if (disposedSet.has(mat)) return;
  disposedSet.add(mat);
  for (const slot of TEX_SLOTS) {
    const t = mat[slot];
    if (t && !disposedSet.has(t)) {
      disposedSet.add(t);
      t.dispose();
    }
  }
  mat.dispose();
}

function disposeAllCachedTextures(disposedSet) {
  texturePendingClones.clear();
  for (const tex of textureCache.values()) {
    if (!disposedSet.has(tex)) {
      disposedSet.add(tex);
      if (tex.image && typeof tex.image.close === 'function') {
        try { tex.image.close(); } catch {}
      }
      tex.dispose();
    }
  }
  textureCache.clear();
}

function sampleRamp(t, stops) {
  const x = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (x >= a[0] && x <= b[0]) {
      const f = (x - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
        a[3] + (b[3] - a[3]) * f,
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

const STRAIN_STOPS = [
  [0.0, 0.15, 0.39, 0.92],
  [0.33, 0.13, 0.77, 0.37],
  [0.52, 0.98, 0.80, 0.08],
  [0.75, 0.98, 0.45, 0.09],
  [1.0, 0.94, 0.27, 0.27],
];

const WRINKLE_STOPS = [
  [0.0, 0.13, 0.17, 0.25],
  [0.2, 0.08, 0.68, 0.65],
  [0.52, 0.96, 0.62, 0.04],
  [1.0, 0.96, 0.25, 0.37],
];

const AIRGAP_STOPS = [
  [0.0, 0.94, 0.27, 0.27],
  [0.16, 0.96, 0.62, 0.04],
  [0.42, 0.13, 0.77, 0.37],
  [0.75, 0.22, 0.74, 0.97],
  [1.0, 0.39, 0.40, 0.95],
];

// B1 + P1: Welded topology diagnostics — skips degenerate triangles, collision-free edge keys, preserves real folds on shared edges
function computeWeldedPieceDiagnostics(world3d, raw2dMm, triPos, shrinkWeft, shrinkWarp) {
  const nv = world3d.length / 3;
  const nf = triPos.length / 3;
  const sWeft = (shrinkWeft > 0.1 ? shrinkWeft : 1.0) * MM_TO_M;
  const sWarp = (shrinkWarp > 0.1 ? shrinkWarp : 1.0) * MM_TO_M;

  const triNormals = new Float32Array(nf * 3);
  const triValid = new Uint8Array(nf);
  const vertNormals = new Float32Array(nv * 3);
  const edgeMap = new Map();
  const useIntKey = nv < 67108864;

  for (let t = 0; t < nf; t++) {
    const a = triPos[t * 3];
    const b = triPos[t * 3 + 1];
    const c = triPos[t * 3 + 2];
    const ax = world3d[a * 3], ay = world3d[a * 3 + 1], az = world3d[a * 3 + 2];
    const e1x = world3d[b * 3] - ax, e1y = world3d[b * 3 + 1] - ay, e1z = world3d[b * 3 + 2] - az;
    const e2x = world3d[c * 3] - ax, e2y = world3d[c * 3 + 1] - ay, e2z = world3d[c * 3 + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      triValid[t] = 1;
      const inv = 1 / len;
      triNormals[t * 3] = nx * inv;
      triNormals[t * 3 + 1] = ny * inv;
      triNormals[t * 3 + 2] = nz * inv;
      vertNormals[a * 3] += nx; vertNormals[a * 3 + 1] += ny; vertNormals[a * 3 + 2] += nz;
      vertNormals[b * 3] += nx; vertNormals[b * 3 + 1] += ny; vertNormals[b * 3 + 2] += nz;
      vertNormals[c * 3] += nx; vertNormals[c * 3 + 1] += ny; vertNormals[c * 3 + 2] += nz;
    }

    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const p0 = pairs[k][0], p1 = pairs[k][1];
      if (p0 === p1) continue;
      const u = p0 < p1 ? p0 : p1;
      const v = p0 < p1 ? p1 : p0;
      const key = useIntKey ? u * 67108864 + v : `${u}_${v}`;
      let entry = edgeMap.get(key);
      if (!entry) {
        entry = { u, v, tris: [t] };
        edgeMap.set(key, entry);
      } else {
        entry.tris.push(t);
      }
    }
  }

  for (let i = 0; i < nv; i++) {
    const nx = vertNormals[i * 3], ny = vertNormals[i * 3 + 1], nz = vertNormals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      vertNormals[i * 3] = nx / len;
      vertNormals[i * 3 + 1] = ny / len;
      vertNormals[i * 3 + 2] = nz / len;
    } else {
      vertNormals[i * 3 + 2] = 1;
    }
  }

  const strainSum = new Float32Array(nv);
  const strainAbsSum = new Float32Array(nv);
  const strainCnt = new Uint16Array(nv);
  const dihedralSum = new Float32Array(nv);
  const dihedralCnt = new Uint16Array(nv);
  const isBoundary = new Uint8Array(nv);
  const boundaryPairs = [];
  const adjFolded = new Map();

  for (const entry of edgeMap.values()) {
    const { u, v, tris } = entry;
    const dx2 = (raw2dMm[u * 3] - raw2dMm[v * 3]) * sWeft;
    const dy2 = (raw2dMm[u * 3 + 1] - raw2dMm[v * 3 + 1]) * sWarp;
    const d2 = Math.hypot(dx2, dy2);

    const dx3 = world3d[u * 3] - world3d[v * 3];
    const dy3 = world3d[u * 3 + 1] - world3d[v * 3 + 1];
    const dz3 = world3d[u * 3 + 2] - world3d[v * 3 + 2];
    const d3 = Math.hypot(dx3, dy3, dz3);

    if (d2 > 1e-6) {
      const s = (d3 - d2) / d2;
      strainSum[u] += s; strainAbsSum[u] += Math.abs(s); strainCnt[u]++;
      strainSum[v] += s; strainAbsSum[v] += Math.abs(s); strainCnt[v]++;
    }

    if (tris.length === 1) {
      isBoundary[u] = 1;
      isBoundary[v] = 1;
      boundaryPairs.push(u, v);
    } else if (tris.length === 2) {
      const t0 = tris[0], t1 = tris[1];
      if (triValid[t0] && triValid[t1]) {
        const dot =
          triNormals[t0 * 3] * triNormals[t1 * 3] +
          triNormals[t0 * 3 + 1] * triNormals[t1 * 3 + 1] +
          triNormals[t0 * 3 + 2] * triNormals[t1 * 3 + 2];
        const theta = Math.acos(Math.max(-1, Math.min(1, dot)));
        dihedralSum[u] += theta; dihedralCnt[u]++;
        dihedralSum[v] += theta; dihedralCnt[v]++;
      }
    }
  }

  for (const entry of edgeMap.values()) {
    const { u, v } = entry;
    if (dihedralCnt[u] === 0 && dihedralCnt[v] > 0) {
      let arr = adjFolded.get(u);
      if (!arr) { arr = []; adjFolded.set(u, arr); }
      arr.push(v);
    } else if (dihedralCnt[v] === 0 && dihedralCnt[u] > 0) {
      let arr = adjFolded.get(v);
      if (!arr) { arr = []; adjFolded.set(v, arr); }
      arr.push(u);
    }
  }

  const strainVals = new Float32Array(nv);
  const strainAbsVals = new Float32Array(nv);
  const curvRad = new Float32Array(nv);
  const hasRealFold = new Uint8Array(nv);
  const strainColors = new Float32Array(nv * 3);
  const wrinkleColors = new Float32Array(nv * 3);

  for (let i = 0; i < nv; i++) {
    strainVals[i] = strainCnt[i] > 0 ? strainSum[i] / strainCnt[i] : 0;
    strainAbsVals[i] = strainCnt[i] > 0 ? strainAbsSum[i] / strainCnt[i] : 0;
    if (dihedralCnt[i] > 0) {
      curvRad[i] = dihedralSum[i] / dihedralCnt[i];
      hasRealFold[i] = 1;
    }
  }
  // Only vertices with zero incident interior edges inherit neighbor curvature
  for (let i = 0; i < nv; i++) {
    if (!hasRealFold[i]) {
      const nbs = adjFolded.get(i);
      if (nbs && nbs.length > 0) {
        let sum = 0;
        for (let k = 0; k < nbs.length; k++) sum += curvRad[nbs[k]];
        curvRad[i] = sum / nbs.length;
      }
    }
  }

  const MAX_FOLD_RAD = (45 * Math.PI) / 180;
  for (let i = 0; i < nv; i++) {
    const ts = (strainVals[i] + 0.04) / 0.12;
    const sc = sampleRamp(ts, STRAIN_STOPS);
    strainColors[i * 3] = sc[0];
    strainColors[i * 3 + 1] = sc[1];
    strainColors[i * 3 + 2] = sc[2];

    const tc = curvRad[i] / MAX_FOLD_RAD;
    const wc = sampleRamp(tc, WRINKLE_STOPS);
    wrinkleColors[i * 3] = wc[0];
    wrinkleColors[i * 3 + 1] = wc[1];
    wrinkleColors[i * 3 + 2] = wc[2];
  }

  return {
    vertNormals,
    strainVals,
    strainAbsVals,
    curvRad,
    hasRealFold,
    isBoundary,
    boundaryPairs: new Uint32Array(boundaryPairs),
    strainColors,
    wrinkleColors,
  };
}

// Exact point-to-triangle closest point (Ericson)
function closestPointOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, out) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return; }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz;
    return;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return; }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz;
    return;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out[0] = bx + w * (cx - bx); out[1] = by + w * (cy - by); out[2] = bz + w * (cz - bz);
    return;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  out[0] = ax + abx * v + acx * w;
  out[1] = ay + aby * v + acy * w;
  out[2] = az + abz * v + acz * w;
}

// P0 + P1: Compact 3D Triangle BVH (zero grid flood freeze, exact global nearest distance without 150 mm cap!)
function buildAvatarBVH(positions, indices) {
  const nf = Math.floor(indices.length / 3);
  const triNormals = new Float32Array(nf * 3);
  const centroids = new Float32Array(nf * 3);
  const triMin = new Float32Array(nf * 3);
  const triMax = new Float32Array(nf * 3);
  const triOrder = new Uint32Array(nf);

  for (let t = 0; t < nf; t++) {
    triOrder[t] = t;
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      triNormals[t * 3] = nx / len;
      triNormals[t * 3 + 1] = ny / len;
      triNormals[t * 3 + 2] = nz / len;
    }

    centroids[t * 3] = (ax + bx + cx) / 3;
    centroids[t * 3 + 1] = (ay + by + cy) / 3;
    centroids[t * 3 + 2] = (az + bz + cz) / 3;
    triMin[t * 3] = Math.min(ax, bx, cx);
    triMin[t * 3 + 1] = Math.min(ay, by, cy);
    triMin[t * 3 + 2] = Math.min(az, bz, cz);
    triMax[t * 3] = Math.max(ax, bx, cx);
    triMax[t * 3 + 1] = Math.max(ay, by, cy);
    triMax[t * 3 + 2] = Math.max(az, bz, cz);
  }

  const maxNodes = Math.max(1, nf * 2);
  const nodeMin = new Float32Array(maxNodes * 3);
  const nodeMax = new Float32Array(maxNodes * 3);
  const nodeLeft = new Int32Array(maxNodes);  // if >= 0: left child; if < 0: -(start + 1)
  const nodeRight = new Int32Array(maxNodes); // if leaf: count; else right child
  let nodeCount = 0;

  function buildNode(start, count) {
    const nid = nodeCount++;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (let i = start; i < start + count; i++) {
      const t = triOrder[i] * 3;
      if (triMin[t] < minX) minX = triMin[t];
      if (triMin[t + 1] < minY) minY = triMin[t + 1];
      if (triMin[t + 2] < minZ) minZ = triMin[t + 2];
      if (triMax[t] > maxX) maxX = triMax[t];
      if (triMax[t + 1] > maxY) maxY = triMax[t + 1];
      if (triMax[t + 2] > maxZ) maxZ = triMax[t + 2];

      const cx = centroids[t], cy = centroids[t + 1], cz = centroids[t + 2];
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
    }

    nodeMin[nid * 3] = minX; nodeMin[nid * 3 + 1] = minY; nodeMin[nid * 3 + 2] = minZ;
    nodeMax[nid * 3] = maxX; nodeMax[nid * 3 + 1] = maxY; nodeMax[nid * 3 + 2] = maxZ;

    if (count <= 8) {
      nodeLeft[nid] = -(start + 1);
      nodeRight[nid] = count;
      return nid;
    }

    const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ;
    let axis = 0;
    if (ey > ex && ey >= ez) axis = 1;
    else if (ez > ex && ez >= ey) axis = 2;

    const mid = axis === 0 ? (cMinX + cMaxX) * 0.5 : axis === 1 ? (cMinY + cMaxY) * 0.5 : (cMinZ + cMaxZ) * 0.5;
    let left = start;
    let right = start + count - 1;
    while (left <= right) {
      if (centroids[triOrder[left] * 3 + axis] < mid) {
        left++;
      } else {
        const tmp = triOrder[left];
        triOrder[left] = triOrder[right];
        triOrder[right] = tmp;
        right--;
      }
    }

    let leftCount = left - start;
    if (leftCount === 0 || leftCount === count) {
      leftCount = count >> 1;
    }
    nodeLeft[nid] = buildNode(start, leftCount);
    nodeRight[nid] = buildNode(start + leftCount, count - leftCount);
    return nid;
  }

  if (nf > 0) buildNode(0, nf);
  return { positions, indices, triNormals, triOrder, nodeMin, nodeMax, nodeLeft, nodeRight, nf };
}

function aabbDistSq(px, py, pz, nodeMin, nodeMax, nid) {
  const i = nid * 3;
  let d2 = 0;
  if (px < nodeMin[i]) { const d = nodeMin[i] - px; d2 += d * d; }
  else if (px > nodeMax[i]) { const d = px - nodeMax[i]; d2 += d * d; }
  if (py < nodeMin[i + 1]) { const d = nodeMin[i + 1] - py; d2 += d * d; }
  else if (py > nodeMax[i + 1]) { const d = py - nodeMax[i + 1]; d2 += d * d; }
  if (pz < nodeMin[i + 2]) { const d = nodeMin[i + 2] - pz; d2 += d * d; }
  else if (pz > nodeMax[i + 2]) { const d = pz - nodeMax[i + 2]; d2 += d * d; }
  return d2;
}

const _tmpClosest = new Float32Array(3);
const _bvhStack = new Int32Array(128);

function queryBVHSignedDistance(bvh, px, py, pz, outClosest = null) {
  if (!bvh || bvh.nf === 0) return 0.15;
  const { positions, indices, triNormals, triOrder, nodeMin, nodeMax, nodeLeft, nodeRight } = bvh;
  let bestD2 = Infinity;
  let bestTri = -1;
  let bestQx = 0, bestQy = 0, bestQz = 0;

  let sp = 0;
  _bvhStack[sp++] = 0;

  while (sp > 0) {
    const nid = _bvhStack[--sp];
    if (aabbDistSq(px, py, pz, nodeMin, nodeMax, nid) >= bestD2) continue;

    const left = nodeLeft[nid];
    if (left < 0) {
      const start = -(left + 1);
      const count = nodeRight[nid];
      for (let i = start; i < start + count; i++) {
        const t = triOrder[i];
        const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
        closestPointOnTriangle(
          px, py, pz,
          positions[a], positions[a + 1], positions[a + 2],
          positions[b], positions[b + 1], positions[b + 2],
          positions[c], positions[c + 1], positions[c + 2],
          _tmpClosest
        );
        const dx = px - _tmpClosest[0], dy = py - _tmpClosest[1], dz = pz - _tmpClosest[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestTri = t;
          bestQx = _tmpClosest[0];
          bestQy = _tmpClosest[1];
          bestQz = _tmpClosest[2];
        }
      }
    } else {
      const right = nodeRight[nid];
      const dl = aabbDistSq(px, py, pz, nodeMin, nodeMax, left);
      const dr = aabbDistSq(px, py, pz, nodeMin, nodeMax, right);
      if (dl < dr) {
        if (dr < bestD2) _bvhStack[sp++] = right;
        if (dl < bestD2) _bvhStack[sp++] = left;
      } else {
        if (dl < bestD2) _bvhStack[sp++] = left;
        if (dr < bestD2) _bvhStack[sp++] = right;
      }
    }
  }

  if (bestTri === -1) return 0.15;
  const dist = Math.sqrt(bestD2);
  const nx = triNormals[bestTri * 3], ny = triNormals[bestTri * 3 + 1], nz = triNormals[bestTri * 3 + 2];
  const dot = (px - bestQx) * nx + (py - bestQy) * ny + (pz - bestQz) * nz;
  if (outClosest) {
    outClosest[0] = bestQx; outClosest[1] = bestQy; outClosest[2] = bestQz;
    outClosest[3] = nx; outClosest[4] = ny; outClosest[5] = nz;
  }
  return dot >= 0 ? dist : -dist;
}

async function ensureAirGapComputed(expectedToken = activeLoadToken) {
  if (garmentDiag.airGapComputed) return true;
  if (!currentFileId || !currentMeta?.hasAvatar) {
    showToast('Air-Gap map requires an avatar in this .sproj', 2600);
    return false;
  }
  if (!avatarBodyBVH) {
    const ok = await loadAvatarData(false);
    if (!ok || !avatarBodyBVH || expectedToken !== activeLoadToken) return false;
  }

  const t0 = performance.now();
  const allMm = [];
  let tightCount = 0;
  let penCount = 0;

  for (const rec of pieceRecords) {
    const nv = rec.weldedWorld3d.length / 3;
    const weldedColors = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      const signedM = queryBVHSignedDistance(
        avatarBodyBVH,
        rec.weldedWorld3d[i * 3],
        rec.weldedWorld3d[i * 3 + 1],
        rec.weldedWorld3d[i * 3 + 2]
      );
      const dmm = signedM * 1000;
      allMm.push(dmm);
      if (dmm < -0.5) penCount++;
      if (dmm < 4.0) tightCount++;
      if (dmm < -0.5) {
        weldedColors[i * 3] = 0.93;
        weldedColors[i * 3 + 1] = 0.28;
        weldedColors[i * 3 + 2] = 0.60;
      } else {
        const c = sampleRamp(Math.max(0, dmm) / 50.0, AIRGAP_STOPS);
        weldedColors[i * 3] = c[0];
        weldedColors[i * 3 + 1] = c[1];
        weldedColors[i * 3 + 2] = c[2];
      }
    }
    rec.airgapColors = expandWeldedToRender(weldedColors, 3, rec.triPosMap);
  }

  if (expectedToken !== activeLoadToken) return false;
  allMm.sort((a, b) => a - b);
  const n = allMm.length || 1;
  garmentDiag.airGapComputed = true;
  garmentDiag.airGapMinMm = allMm[0] || 0;
  garmentDiag.airGapMedianMm = allMm[Math.floor(n * 0.5)] || 0;
  garmentDiag.airGapP95Mm = allMm[Math.floor(n * 0.95)] || 0;
  garmentDiag.airGapTightPct = (tightCount / n) * 100;
  garmentDiag.airGapPenPct = (penCount / n) * 100;
  showToast(`Exact BVH Air-Gap computed in ${Math.round(performance.now() - t0)} ms`, 1800);
  return true;
}

function expandWeldedToRender(weldedArr, stride, triPosMap) {
  if (!triPosMap) return weldedArr;
  const out = new Float32Array(triPosMap.length * stride);
  for (let i = 0; i < triPosMap.length; i++) {
    const vi = triPosMap[i];
    for (let k = 0; k < stride; k++) out[i * stride + k] = weldedArr[vi * stride + k];
  }
  return out;
}

// P1 fix: deduplicated disposal via Set across geometries, materials, and all texture channels
function clearGarment() {
  const disposed = new Set();
  garmentGroup.traverse((obj) => {
    if (obj === garmentGroup || obj === buttonsGroup) return;
    if (obj.geometry && !disposed.has(obj.geometry)) {
      disposed.add(obj.geometry);
      obj.geometry.dispose();
    }
    if (obj.material) disposeMaterialClean(obj.material, disposed);
  });
  for (const rec of pieceRecords) {
    disposeMaterialClean(rec.pbrMat, disposed);
    disposeMaterialClean(rec.clayMat, disposed);
    disposeMaterialClean(rec.pieceMat, disposed);
    disposeMaterialClean(rec.diagMat, disposed);
    disposeMaterialClean(rec.normalMat, disposed);
  }
  garmentGroup.clear();
  buttonsGroup.clear();
  garmentGroup.add(buttonsGroup);
  stageGroup.rotation.y = 0;

  disposeAllCachedTextures(disposed);
  pieceRecords = [];
  buttonRecords = [];
  zipperPatchRecords = [];
  zipperHwRecords = [];
  seamClusters = [];
  seamClustersBuilt = false;
  hasExternalMesh = false;
  pokeImpulses.length = 0;
  selectedPieceIdx = -1;
  selectedPanelEl.classList.add('hidden');
}

function clearAvatar() {
  const disposed = new Set();
  avatarGroup.traverse((obj) => {
    if (obj.geometry && !disposed.has(obj.geometry)) {
      disposed.add(obj.geometry);
      obj.geometry.dispose();
    }
    if (obj.material) disposeMaterialClean(obj.material, disposed);
  });
  avatarGroup.clear();
  avatarLoadedForId = null;
  avatarBodyBVH = null;
  avatarInflightPromise = null;
  avatarGroup.visible = false;
  btnAvatar.classList.remove('active');
}

// P0 fix: strict bounds validation when unpacking binary header & slices
function unpackHeaderAndBody(arrayBuffer) {
  if (arrayBuffer.byteLength < 8) throw new Error('Truncated binary bundle');
  const dv = new DataView(arrayBuffer);
  const headerLen = dv.getUint32(0, true);
  if (headerLen === 0 || 4 + headerLen > arrayBuffer.byteLength) {
    throw new Error('Invalid binary header length');
  }
  const metaStr = new TextDecoder('utf-8').decode(new Uint8Array(arrayBuffer, 4, headerLen));
  const meta = JSON.parse(metaStr);
  const bodyOffset = 4 + headerLen;
  return { meta, bodyOffset };
}

function sliceView(arrayBuffer, bodyOffset, slice, TypedArrayCtor) {
  if (!slice || typeof slice.offset !== 'number' || typeof slice.length !== 'number') {
    throw new Error('Missing binary buffer slice');
  }
  const byteOff = bodyOffset + slice.offset;
  const byteLen = slice.length;
  const bpe = TypedArrayCtor.BYTES_PER_ELEMENT;
  if (byteOff < bodyOffset || byteLen < 0 || byteOff + byteLen > arrayBuffer.byteLength || (byteOff % bpe) !== 0 || (byteLen % bpe) !== 0) {
    throw new Error('Out-of-bounds or unaligned binary slice');
  }
  return new TypedArrayCtor(arrayBuffer, byteOff, byteLen / bpe);
}

function makeFabricMaterial(fileId, fab, isHardware = false) {
  const c = fab?.color || [0.92, 0.92, 0.92, 1];
  const color = new THREE.Color(c[0], c[1], c[2]);
  const rawMetal = Math.min(1, Math.max(0.0, fab?.metalness ?? 0.0));
  const metalness = isHardware || rawMetal >= 0.45 ? rawMetal : rawMetal * 0.25;
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: Math.min(1, Math.max(0.15, fab?.roughness ?? 0.82)),
    metalness,
    side: THREE.DoubleSide,
    transparent: (fab?.alpha ?? 1) < 0.98,
    opacity: fab?.alpha ?? 1,
  });

  if (fileId && fab?.diffuse?.name) {
    mat.map = getConfiguredTexture(fileId, fab.diffuse, true);
  }
  if (fileId && fab?.normal?.name) {
    mat.normalMap = getConfiguredTexture(fileId, fab.normal, false);
    const ns = fab.normalStrength ?? 0.7;
    mat.normalScale = new THREE.Vector2(ns * 0.65, ns * 0.65);
  }
  return mat;
}

function computeMmUVArray(rawUvVec3, count, fabricMatrix) {
  const out = new Float32Array(count * 2);
  const m = fabricMatrix || [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let i = 0; i < count; i++) {
    const ux = rawUvVec3[i * 3];
    const uy = rawUvVec3[i * 3 + 1];
    out[i * 2] = m[0] * ux + m[4] * uy + m[12];
    out[i * 2 + 1] = m[1] * ux + m[5] * uy + m[13];
  }
  return out;
}

// Built lazily only when Wind Play is enabled
function ensureSeamClustersBuilt() {
  if (seamClustersBuilt) return;
  seamClustersBuilt = true;
  const cellSize = 0.004;
  const inv = 1 / cellSize;
  const buckets = new Map();
  const nodes = [];

  for (let p = 0; p < pieceRecords.length; p++) {
    const rec = pieceRecords[p];
    const nv = rec.weldedWorld3d.length / 3;
    for (let v = 0; v < nv; v++) {
      if (!rec.isBoundary[v]) continue;
      const x = rec.weldedWorld3d[v * 3];
      const y = rec.weldedWorld3d[v * 3 + 1];
      const z = rec.weldedWorld3d[v * 3 + 2];
      const nodeIdx = nodes.length;
      nodes.push({ p, v, x, y, z, cluster: -1 });
      const key = `${Math.floor(x * inv)},${Math.floor(y * inv)},${Math.floor(z * inv)}`;
      let b = buckets.get(key);
      if (!b) { b = []; buckets.set(key, b); }
      if (b.length < 32) b.push(nodeIdx);
    }
  }

  const maxD2 = 0.0025 * 0.0025;
  const clusters = [];
  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i];
    if (ni.cluster !== -1) continue;
    const cx = Math.floor(ni.x * inv);
    const cy = Math.floor(ni.y * inv);
    const cz = Math.floor(ni.z * inv);
    const members = [ni];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const b = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!b) continue;
          for (let k = 0; k < b.length; k++) {
            const j = b[k];
            if (j <= i) continue;
            const nj = nodes[j];
            if (nj.cluster !== -1 || nj.p === ni.p) continue;
            const d2 = (ni.x - nj.x) ** 2 + (ni.y - nj.y) ** 2 + (ni.z - nj.z) ** 2;
            if (d2 <= maxD2) members.push(nj);
          }
        }
      }
    }
    if (members.length > 1) {
      const cid = clusters.length;
      let avgMob = 0;
      for (const m of members) {
        m.cluster = cid;
        avgMob += pieceRecords[m.p].weldedMobility[m.v];
      }
      avgMob /= members.length;
      for (const m of members) {
        pieceRecords[m.p].weldedMobility[m.v] = avgMob;
      }
      clusters.push(members);
    }
  }
  seamClusters = clusters;
}

const _bP0 = new THREE.Vector3();
const _bP1 = new THREE.Vector3();
const _bP2 = new THREE.Vector3();
const _bPos = new THREE.Vector3();
const _bE1 = new THREE.Vector3();
const _bE2 = new THREE.Vector3();
const _bNorm = new THREE.Vector3();
const _bTan = new THREE.Vector3();
const _bBitan = new THREE.Vector3();
const _bMat = new THREE.Matrix4();
const _bQuat = new THREE.Quaternion();
const _bRotZ = new THREE.Quaternion();
const _tPos = new THREE.Vector3();

function buildButtons(meta, arrayBuffer, bodyOffset, fileId) {
  buttonsGroup.clear();
  buttonRecords = [];
  zipperPatchRecords = [];
  zipperHwRecords = [];

  if (meta.buttons && meta.buttons.length && meta.buttonMeshes) {
    const templates = new Map();
    for (const [styleKey, bm] of Object.entries(meta.buttonMeshes)) {
      const rawPos = sliceView(arrayBuffer, bodyOffset, bm.buffers.pos, Float32Array);
      const tri = sliceView(arrayBuffer, bodyOffset, bm.buffers.tri, Uint32Array);
      const scaledPos = new Float32Array(rawPos.length);
      for (let i = 0; i < rawPos.length; i++) scaledPos[i] = rawPos[i] * MM_TO_M;

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(scaledPos, 3));
      geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tri), 1));
      geom.computeVertexNormals();

      // P1 fix: pass single Material when subMeshes is empty (never 1-element array without groups!)
      let material;
      if (bm.subMeshes && bm.subMeshes.length) {
        const mats = [];
        for (let s = 0; s < bm.subMeshes.length; s++) {
          const sm = bm.subMeshes[s];
          geom.addGroup(sm.startFace * 3, sm.faceCount * 3, s);
          mats.push(makeFabricMaterial(fileId, sm.material, true));
        }
        material = mats;
      } else {
        material = new THREE.MeshStandardMaterial({ color: 0xd99b26, roughness: 0.4, metalness: 0.8 });
      }
      templates.set(styleKey, { geom, material });
    }

    for (const b of meta.buttons) {
      const tpl = templates.get(b.styleKey);
      const hostRec = pieceRecords[b.pieceIdx];
      if (!tpl || !hostRec) continue;
      const mesh = new THREE.Mesh(tpl.geom, tpl.material);
      mesh.name = b.name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      buttonsGroup.add(mesh);
      buttonRecords.push({ meta: b, hostRec, mesh });
    }
  }

  for (const zp of meta.zipperPatches || []) {
    const hostRec = pieceRecords[zp.hostPieceIdx];
    if (!hostRec) continue;
    const bindVerts = sliceView(arrayBuffer, bodyOffset, zp.buffers.bindVerts, Uint32Array);
    const bindBary = sliceView(arrayBuffer, bodyOffset, zp.buffers.bindBary, Float32Array);
    const uvArr = sliceView(arrayBuffer, bodyOffset, zp.buffers.uv, Float32Array);
    const tri = sliceView(arrayBuffer, bodyOffset, zp.buffers.tri, Uint32Array);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(zp.nv * 3), 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvArr), 2));
    geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tri), 1));

    const mat = makeFabricMaterial(fileId, zp.material, true);
    mat.alphaTest = 0.25;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -1.0;
    mat.polygonOffsetUnits = -2.0;

    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = zp.name;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    buttonsGroup.add(mesh);
    zipperPatchRecords.push({
      meta: zp,
      hostRec,
      bindVerts: new Uint32Array(bindVerts),
      bindBary: new Float32Array(bindBary),
      mesh,
    });
  }

  for (const zhw of meta.zipperHardware || []) {
    const hostRec = pieceRecords[zhw.hostPieceIdx];
    if (!hostRec) continue;
    const hwGroup = new THREE.Group();
    hwGroup.name = zhw.name;
    for (const part of zhw.parts || []) {
      const rawPos = sliceView(arrayBuffer, bodyOffset, part.buffers.pos, Float32Array);
      const tri = sliceView(arrayBuffer, bodyOffset, part.buffers.tri, Uint32Array);
      const scaledPos = new Float32Array(rawPos.length);
      const lo = part.localOffsetMm || [0, 0, 0];
      for (let i = 0; i < rawPos.length / 3; i++) {
        scaledPos[i * 3] = (rawPos[i * 3] + lo[0]) * MM_TO_M;
        scaledPos[i * 3 + 1] = (rawPos[i * 3 + 1] + lo[1]) * MM_TO_M;
        scaledPos[i * 3 + 2] = (rawPos[i * 3 + 2] + lo[2]) * MM_TO_M;
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(scaledPos, 3));
      geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tri), 1));
      geom.computeVertexNormals();
      const mat = makeFabricMaterial(fileId, part.material, true);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = part.name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      hwGroup.add(mesh);
    }
    buttonsGroup.add(hwGroup);
    zipperHwRecords.push({ meta: zhw, hostRec, group: hwGroup });
  }

  updateButtonTransforms();
}

function updateButtonTransforms() {
  for (const br of buttonRecords) {
    const { meta: b, hostRec, mesh } = br;
    mesh.visible = hostRec.mesh.visible;
    const fv = b.faceVertices;
    const w = b.barycentric;
    const wp = hostRec.liveWeldedPos;
    const ex = hostRec.mesh.position;

    const i0 = fv[0] * 3, i1 = fv[1] * 3, i2 = fv[2] * 3;
    if (i0 + 2 >= wp.length || i1 + 2 >= wp.length || i2 + 2 >= wp.length) continue;

    _bP0.set(wp[i0] + ex.x, wp[i0 + 1] + ex.y, wp[i0 + 2] + ex.z);
    _bP1.set(wp[i1] + ex.x, wp[i1 + 1] + ex.y, wp[i1 + 2] + ex.z);
    _bP2.set(wp[i2] + ex.x, wp[i2 + 1] + ex.y, wp[i2 + 2] + ex.z);

    _bPos.set(
      _bP0.x * w[0] + _bP1.x * w[1] + _bP2.x * w[2],
      _bP0.y * w[0] + _bP1.y * w[1] + _bP2.y * w[2],
      _bP0.z * w[0] + _bP1.z * w[1] + _bP2.z * w[2]
    );

    _bE1.subVectors(_bP1, _bP0);
    _bE2.subVectors(_bP2, _bP0);
    _bNorm.crossVectors(_bE1, _bE2);
    if (_bNorm.lengthSq() < 1e-12) _bNorm.set(0, 0, 1);
    else _bNorm.normalize();
    if (b.invert) _bNorm.negate();

    const outCheck = _bPos.clone().sub(garmentCenter);
    if (!b.invert && _bNorm.dot(outCheck) < 0) _bNorm.negate();

    _bTan.copy(_bE1);
    if (_bTan.lengthSq() < 1e-12) _bTan.set(1, 0, 0);
    else _bTan.normalize();
    _bBitan.crossVectors(_bNorm, _bTan).normalize();
    _bTan.crossVectors(_bBitan, _bNorm).normalize();

    _bMat.makeBasis(_bTan, _bBitan, _bNorm);
    _bQuat.setFromRotationMatrix(_bMat);
    if (b.angle) {
      _bRotZ.setFromAxisAngle(new THREE.Vector3(0, 0, 1), (b.angle * Math.PI) / 180);
      _bQuat.multiply(_bRotZ);
    }

    mesh.position.copy(_bPos).addScaledVector(_bNorm, 0.0008);
    mesh.quaternion.copy(_bQuat);
  }

  for (const zpr of zipperPatchRecords) {
    const { meta: zp, hostRec, bindVerts, bindBary, mesh } = zpr;
    mesh.visible = hostRec.mesh.visible;
    const wp = hostRec.liveWeldedPos;
    const ex = hostRec.mesh.position;
    const posAttr = mesh.geometry.getAttribute('position');
    const out = posAttr.array;

    for (let i = 0; i < zp.nv; i++) {
      const i0 = bindVerts[i * 3] * 3;
      const i1 = bindVerts[i * 3 + 1] * 3;
      const i2 = bindVerts[i * 3 + 2] * 3;
      const w0 = bindBary[i * 3], w1 = bindBary[i * 3 + 1], w2 = bindBary[i * 3 + 2];

      _bP0.set(wp[i0] + ex.x, wp[i0 + 1] + ex.y, wp[i0 + 2] + ex.z);
      _bP1.set(wp[i1] + ex.x, wp[i1 + 1] + ex.y, wp[i1 + 2] + ex.z);
      _bP2.set(wp[i2] + ex.x, wp[i2 + 1] + ex.y, wp[i2 + 2] + ex.z);

      _bPos.set(
        _bP0.x * w0 + _bP1.x * w1 + _bP2.x * w2,
        _bP0.y * w0 + _bP1.y * w1 + _bP2.y * w2,
        _bP0.z * w0 + _bP1.z * w1 + _bP2.z * w2
      );
      _bE1.subVectors(_bP1, _bP0);
      _bE2.subVectors(_bP2, _bP0);
      _bNorm.crossVectors(_bE1, _bE2);
      if (_bNorm.lengthSq() < 1e-12) _bNorm.set(0, 0, 1);
      else _bNorm.normalize();
      if (_bNorm.dot(_bPos.clone().sub(garmentCenter)) < 0) _bNorm.negate();

      out[i * 3] = _bPos.x + _bNorm.x * 0.0004;
      out[i * 3 + 1] = _bPos.y + _bNorm.y * 0.0004;
      out[i * 3 + 2] = _bPos.z + _bNorm.z * 0.0004;
    }
    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingSphere();
  }

  for (const hwr of zipperHwRecords) {
    const { meta: hw, hostRec, group } = hwr;
    group.visible = hostRec.mesh.visible;
    const wp = hostRec.liveWeldedPos;
    const ex = hostRec.mesh.position;

    const evalBary = (fv, bw, dst) => {
      const i0 = fv[0] * 3, i1 = fv[1] * 3, i2 = fv[2] * 3;
      _bP0.set(wp[i0] + ex.x, wp[i0 + 1] + ex.y, wp[i0 + 2] + ex.z);
      _bP1.set(wp[i1] + ex.x, wp[i1 + 1] + ex.y, wp[i1 + 2] + ex.z);
      _bP2.set(wp[i2] + ex.x, wp[i2 + 1] + ex.y, wp[i2 + 2] + ex.z);
      dst.set(
        _bP0.x * bw[0] + _bP1.x * bw[1] + _bP2.x * bw[2],
        _bP0.y * bw[0] + _bP1.y * bw[1] + _bP2.y * bw[2],
        _bP0.z * bw[0] + _bP1.z * bw[1] + _bP2.z * bw[2]
      );
    };

    evalBary(hw.anchorVerts, hw.anchorBary, _bPos);
    _bE1.subVectors(_bP1, _bP0);
    _bE2.subVectors(_bP2, _bP0);
    _bNorm.crossVectors(_bE1, _bE2);
    if (_bNorm.lengthSq() < 1e-12) _bNorm.set(0, 0, 1);
    else _bNorm.normalize();
    if (_bNorm.dot(_bPos.clone().sub(garmentCenter)) < 0) _bNorm.negate();

    evalBary(hw.tangentVerts, hw.tangentBary, _tPos);
    _bBitan.subVectors(_tPos, _bPos).multiplyScalar(hw.tangentSign || -1.0);
    _bBitan.addScaledVector(_bNorm, -_bBitan.dot(_bNorm));
    if (_bBitan.lengthSq() < 1e-12) _bBitan.set(0, 1, 0);
    else _bBitan.normalize();
    _bTan.crossVectors(_bBitan, _bNorm).normalize();

    _bMat.makeBasis(_bTan, _bBitan, _bNorm);
    group.position.copy(_bPos).addScaledVector(_bNorm, 0.0012);
    group.quaternion.setFromRotationMatrix(_bMat);
  }
}

function renderPhysicsSummary(meta) {
  const fabs = Object.values(meta.fabrics || {});
  const primaryFab = fabs[0] || {};
  const ph = primaryFab.physics || {};
  const p0Sim = meta.pieces?.[0]?.sim || {};
  const simInfo = meta.simInfo || {};

  simBadgeEl.classList.remove('hidden', 'flat');
  if (garmentDiag.simStatus === 'draped') {
    simBadgeEl.textContent = '✓ Physics Draped';
    physStatusTagEl.textContent = 'DRAPED 3D';
  } else if (garmentDiag.simStatus === 'flat') {
    simBadgeEl.textContent = '⚠ Pre-Sim / Flat';
    simBadgeEl.classList.add('flat');
    physStatusTagEl.textContent = 'UNSIMULATED';
  } else {
    simBadgeEl.textContent = '? Pose Unverified';
    simBadgeEl.classList.add('flat');
    physStatusTagEl.textContent = 'UNKNOWN';
  }

  const bendStr = ph.bendingWarp
    ? `${Math.round(ph.bendingWarp)}/${Math.round(ph.bendingWeft)}/${Math.round(ph.bendingBias)}`
    : '—';
  const shearStr = ph.shearing ? `${Math.round(ph.shearing / 1000)}k` : '—';

  physicsSummaryEl.innerHTML = `
    <div class="kv"><span class="k">3D Strain (Mean / Max)</span><span class="v">${garmentDiag.meanAbsStrainPct.toFixed(2)}% / ${garmentDiag.maxStrainPct.toFixed(1)}%</span></div>
    <div class="kv"><span class="k">Tension (&gt;2%) · Folds</span><span class="v">${garmentDiag.tensionPct.toFixed(1)}% · ${garmentDiag.sharpFoldPct.toFixed(1)}%</span></div>
    <div class="kv"><span class="k">Seams · Particle Dist</span><span class="v">${simInfo.seamPairs || 0} pairs · ${p0Sim.particleDistanceMm || '—'} mm</span></div>
    <div class="kv"><span class="k">Weight · Thickness</span><span class="v">${ph.weightGsm ? ph.weightGsm.toFixed(0) + ' g/m²' : '—'} · ${ph.thicknessMm ? ph.thicknessMm.toFixed(2) + ' mm' : '—'}</span></div>
    <div class="kv"><span class="k">Stretch (W/Wf) · Shear</span><span class="v">${ph.stretchWarp ? Math.round(ph.stretchWarp / 1000) + 'k/' + Math.round(ph.stretchWeft / 1000) + 'k' : '—'} · ${shearStr}</span></div>
    <div class="kv"><span class="k">Bend (W/Wf/B) · Frict</span><span class="v">${bendStr} · ${(ph.frictionDynamic ?? 0).toFixed(2)}</span></div>
  `;
}

function updateLegendUI() {
  if (shadeMode === 'strain') {
    legendCardEl.classList.remove('hidden');
    legendTitleEl.textContent = 'Physics Strain (Saved 3D vs 2D)';
    legendBarEl.style.background = 'linear-gradient(90deg, #2563eb 0%, #22c55e 33%, #facc15 52%, #f97316 75%, #ef4444 100%)';
    legendTicksEl.innerHTML = '<span>-4% comp</span><span>0% rest</span><span>+2%</span><span>+5%</span><span>+8%</span>';
    legendStatsEl.innerHTML = `Mean |ε|: ${garmentDiag.meanAbsStrainPct.toFixed(2)}% · P95: ${garmentDiag.p95StrainPct.toFixed(2)}%<br/>Max: ${garmentDiag.maxStrainPct.toFixed(1)}% · Tension &gt;2%: ${garmentDiag.tensionPct.toFixed(1)}%`;
  } else if (shadeMode === 'wrinkle') {
    legendCardEl.classList.remove('hidden');
    legendTitleEl.textContent = 'Wrinkle Dihedral Fold (Saved 3D)';
    legendBarEl.style.background = 'linear-gradient(90deg, #212b40 0%, #14ada6 20%, #f59e0b 52%, #f43f5e 100%)';
    legendTicksEl.innerHTML = '<span>0° flat</span><span>9° wave</span><span>23° crease</span><span>45°+ fold</span>';
    legendStatsEl.innerHTML = `Mean dihedral: ${garmentDiag.meanCurvDeg.toFixed(1)}°<br/>Sharp creases (&gt;20°): ${garmentDiag.sharpFoldPct.toFixed(1)}%`;
  } else if (shadeMode === 'airgap' && garmentDiag.airGapComputed) {
    legendCardEl.classList.remove('hidden');
    legendTitleEl.textContent = 'Exact BVH Air-Gap vs Avatar (mm)';
    legendBarEl.style.background = 'linear-gradient(90deg, #ec4899 0%, #ef4444 8%, #f59e0b 22%, #22c55e 46%, #38bdf8 76%, #6366f1 100%)';
    legendTicksEl.innerHTML = '<span>&lt;0 pen</span><span>2mm</span><span>10mm</span><span>25mm</span><span>50+mm</span>';
    legendStatsEl.innerHTML = `Min: ${garmentDiag.airGapMinMm.toFixed(1)}mm · Med: ${garmentDiag.airGapMedianMm.toFixed(1)}mm · P95: ${garmentDiag.airGapP95Mm.toFixed(1)}mm<br/>Tight (&lt;4mm): ${garmentDiag.airGapTightPct.toFixed(1)}% · Pen (&lt;-0.5mm): ${garmentDiag.airGapPenPct.toFixed(1)}%`;
  } else {
    legendCardEl.classList.add('hidden');
  }
}

async function loadSprojBundle(fileId, arrayBuffer, loadToken) {
  const tClient0 = performance.now();
  const { meta, bodyOffset } = unpackHeaderAndBody(arrayBuffer);
  if (!meta.format || !String(meta.format).startsWith('style3d-sproj-lite-')) {
    throw new Error('Unsupported bundle format');
  }

  const needsDraco = (meta.pieces || []).some((p) => p.pcEncoding === 'draco');
  const draco = needsDraco ? await getDraco() : null;
  if (loadToken !== activeLoadToken) return;

  // Decode and validate all pieces BEFORE clearing current scene
  const decodedPieces = [];
  const box3D = new THREE.Box3();
  const box2D = new THREE.Box3();
  const tmpV = new THREE.Vector3();
  const m3 = new THREE.Matrix4();
  const m2 = new THREE.Matrix4();

  for (let idx = 0; idx < meta.pieces.length; idx++) {
    const p = meta.pieces[idx];
    const b = p.buffers;
    let raw3d;
    if (p.pcEncoding === 'draco') {
      const pcBytes = sliceView(arrayBuffer, bodyOffset, b.pc3d, Uint8Array);
      raw3d = decodeDracoPoints(draco, pcBytes, p.nv);
    } else {
      raw3d = sliceView(arrayBuffer, bodyOffset, b.pc3d, Float32Array);
      if (raw3d.length !== p.nv * 3) throw new Error(`Vertex count mismatch on piece ${p.name}`);
    }

    const raw2dMm = sliceView(arrayBuffer, bodyOffset, b.pos2d, Float32Array);
    const rawUv = sliceView(arrayBuffer, bodyOffset, b.uv, Float32Array);
    const rawTriPos = sliceView(arrayBuffer, bodyOffset, b.triPos, Uint32Array);
    const triPos = new Uint32Array(rawTriPos);
    const triUv = b.triUv ? new Uint32Array(sliceView(arrayBuffer, bodyOffset, b.triUv, Uint32Array)) : null;

    if (p.isFlipOrientationally3D) {
      for (let t = 0; t + 2 < triPos.length; t += 3) {
        const tmp = triPos[t + 1];
        triPos[t + 1] = triPos[t + 2];
        triPos[t + 2] = tmp;
        if (triUv) {
          const tu = triUv[t + 1];
          triUv[t + 1] = triUv[t + 2];
          triUv[t + 2] = tu;
        }
      }
    }

    m3.fromArray(p.matrix3D);
    const nv = p.nv;
    const world3d = new Float32Array(nv * 3);
    let localMinZ = Infinity, localMaxZ = -Infinity;
    for (let i = 0; i < nv; i++) {
      const lx = raw3d[i * 3], ly = raw3d[i * 3 + 1], lz = raw3d[i * 3 + 2];
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lz)) {
        throw new Error(`Non-finite 3D coordinate in piece ${p.name}`);
      }
      if (lz < localMinZ) localMinZ = lz;
      if (lz > localMaxZ) localMaxZ = lz;
      tmpV.set(lx, ly, lz).applyMatrix4(m3).multiplyScalar(MM_TO_M);
      world3d[i * 3] = tmpV.x;
      world3d[i * 3 + 1] = tmpV.y;
      world3d[i * 3 + 2] = tmpV.z;
      box3D.expandByPoint(tmpV);
    }

    m2.fromArray(p.matrix2D);
    const flat2d = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      tmpV.set(raw2dMm[i * 3], raw2dMm[i * 3 + 1], 0).applyMatrix4(m2).multiplyScalar(MM_TO_M);
      flat2d[i * 3] = tmpV.x;
      flat2d[i * 3 + 1] = tmpV.y;
      flat2d[i * 3 + 2] = 0;
      box2D.expandByPoint(tmpV);
    }

    decodedPieces.push({ p, nv, world3d, flat2d, raw2dMm, rawUv, triPos, triUv, localZSpanMm: localMaxZ - localMinZ });
  }

  if (loadToken !== activeLoadToken) return;

  // Commit new scene atomically
  clearGarment();
  clearAvatar();
  currentFileId = fileId;
  currentMeta = meta;
  windPlayOn = false;
  btnWind.classList.remove('active');

  const c3 = new THREE.Vector3();
  const c2 = new THREE.Vector3();
  box3D.getCenter(c3);
  box2D.getCenter(c2);
  garmentCenter.copy(c3);
  box3D.getSize(garmentSize);
  garmentMinY = box3D.min.y;
  garmentMaxY = box3D.max.y;

  const activeCw = meta.colorways?.[meta.activeColorway] || null;
  const cwFabOverrides = activeCw?.fabrics || {};
  const cwUvMats = activeCw?.pieceFabricMatrices || {};

  let hasAnyDiffuseTex = false;
  for (const p of meta.pieces || []) {
    if (p.isZipper) continue;
    const effFab = cwFabOverrides[p.fabricId] || meta.fabrics?.[p.fabricId];
    if (effFab?.diffuse?.name) hasAnyDiffuseTex = true;
  }

  const allAbsStrain = [];
  let tensionVerts = 0;
  let totalVertsAll = 0;
  let curvSumFolded = 0;
  let foldedCountAll = 0;
  let sharpFoldVerts = 0;
  let curvedPieces = 0;
  let rest2dCount = 0;
  const SHARP_FOLD_RAD = (20 * Math.PI) / 180;

  for (let idx = 0; idx < decodedPieces.length; idx++) {
    const { p, nv, world3d, flat2d, raw2dMm, rawUv, triPos, triUv, localZSpanMm } = decodedPieces[idx];
    if (p.pcEncoding === 'rest2d') rest2dCount++;
    else if (localZSpanMm > 20) curvedPieces++;

    for (let i = 0; i < nv; i++) {
      flat2d[i * 3] = flat2d[i * 3] - c2.x + c3.x;
      flat2d[i * 3 + 1] = flat2d[i * 3 + 1] - c2.y + c3.y;
      flat2d[i * 3 + 2] = c3.z;
    }

    const sim = p.sim || {};
    const diag = computeWeldedPieceDiagnostics(world3d, raw2dMm, triPos, sim.shrinkageWeft, sim.shrinkageWarp);

    let pStrainAbsSum = 0, pStrainMax = 0;
    for (let i = 0; i < nv; i++) {
      const absS = diag.strainAbsVals[i];
      allAbsStrain.push(absS);
      pStrainAbsSum += absS;
      if (absS > pStrainMax) pStrainMax = absS;
      if (diag.strainVals[i] > 0.02) tensionVerts++;
      totalVertsAll++;
      if (diag.hasRealFold[i]) {
        curvSumFolded += diag.curvRad[i];
        foldedCountAll++;
        if (diag.curvRad[i] > SHARP_FOLD_RAD) sharpFoldVerts++;
      }
    }

    const baseFab = meta.fabrics[p.fabricId] || {};
    const effFab = cwFabOverrides[p.fabricId] ? { ...baseFab, ...cwFabOverrides[p.fabricId] } : baseFab;
    const effUvMat = cwUvMats[String(p.id)] || p.fabricMatrix;
    const uvMmAll = computeMmUVArray(rawUv, Math.floor(rawUv.length / 3), effUvMat);

    const geom = new THREE.BufferGeometry();
    let triPosMap = null;

    if (!triUv) {
      geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(world3d), 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(diag.vertNormals), 3));
      if (uvMmAll.length >= nv * 2) {
        geom.setAttribute('uv', new THREE.BufferAttribute(uvMmAll.subarray(0, nv * 2), 2));
      }
      geom.setIndex(new THREE.BufferAttribute(new Uint32Array(triPos), 1));
    } else {
      triPosMap = triPos;
      const nIdx = triPos.length;
      const posRender = expandWeldedToRender(world3d, 3, triPos);
      const normRender = expandWeldedToRender(diag.vertNormals, 3, triPos);
      const uvOut = new Float32Array(nIdx * 2);
      const maxUvIdx = Math.floor(uvMmAll.length / 2);
      for (let i = 0; i < nIdx; i++) {
        const ui = triUv[i];
        if (ui < maxUvIdx) {
          uvOut[i * 2] = uvMmAll[ui * 2];
          uvOut[i * 2 + 1] = uvMmAll[ui * 2 + 1];
        }
      }
      geom.setAttribute('position', new THREE.BufferAttribute(posRender, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(normRender, 3));
      geom.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));
    }

    const renderStrainColors = expandWeldedToRender(diag.strainColors, 3, triPosMap);
    const renderWrinkleColors = expandWeldedToRender(diag.wrinkleColors, 3, triPosMap);

    geom.computeBoundingBox();
    geom.computeBoundingSphere();

    const pieceCenter = new THREE.Vector3();
    geom.boundingBox.getCenter(pieceCenter);
    const explodeDir = pieceCenter.clone().sub(c3);
    if (explodeDir.lengthSq() < 1e-6) explodeDir.set(0, 0, 1);
    else explodeDir.normalize();

    const swatchHex = PIECE_PALETTE[idx % PIECE_PALETTE.length];
    const pbrMat = makeFabricMaterial(fileId, effFab, false);
    const clayMat = new THREE.MeshStandardMaterial({
      color: 0xe6dfd6,
      roughness: 0.72,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const pieceMat = new THREE.MeshStandardMaterial({
      color: swatchHex,
      roughness: 0.65,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const diagMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const normalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });

    const mesh = new THREE.Mesh(geom, pbrMat);
    mesh.name = p.name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.pieceIdx = idx;

    const wireMat = new THREE.MeshBasicMaterial({
      color: 0x0c111d,
      wireframe: true,
      transparent: true,
      opacity: 0.28,
      depthTest: true,
    });
    const wireMesh = new THREE.Mesh(geom, wireMat);
    wireMesh.visible = wireframeOn;
    mesh.add(wireMesh);

    const outGeom = new THREE.BufferGeometry();
    const outPos = new Float32Array(diag.boundaryPairs.length * 3);
    for (let k = 0; k < diag.boundaryPairs.length; k++) {
      const vi = diag.boundaryPairs[k];
      outPos[k * 3] = world3d[vi * 3];
      outPos[k * 3 + 1] = world3d[vi * 3 + 1];
      outPos[k * 3 + 2] = world3d[vi * 3 + 2];
    }
    outGeom.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
    const outlineLine = new THREE.LineSegments(
      outGeom,
      new THREE.LineBasicMaterial({ color: 0x202736, transparent: true, opacity: 0.75 })
    );
    outlineLine.renderOrder = 2;
    mesh.add(outlineLine);

    garmentGroup.add(mesh);

    const pieceSize = new THREE.Vector3();
    geom.boundingBox.getSize(pieceSize);

    const weldedMobility = new Float32Array(nv);
    const ySpan = Math.max(0.15, garmentMaxY - garmentMinY);
    const phys = baseFab.physics || {};
    const stiffnessScale = Math.max(0.35, Math.min(1.4, 240 / Math.max(120, phys.weightGsm || 250)));
    for (let i = 0; i < nv; i++) {
      const hNorm = (garmentMaxY - world3d[i * 3 + 1]) / ySpan;
      const rDist = Math.hypot(world3d[i * 3] - c3.x, world3d[i * 3 + 2] - c3.z);
      weldedMobility[i] = Math.min(1, Math.pow(Math.max(0, hNorm), 1.35) + Math.max(0, rDist - 0.16) * 0.9) * stiffnessScale;
    }

    pieceRecords.push({
      idx,
      meta: p,
      fab: baseFab,
      baseFabricMatrix: p.fabricMatrix,
      swatchHex,
      mesh,
      wireMesh,
      outlineLine,
      boundaryPairs: diag.boundaryPairs,
      isBoundary: diag.isBoundary,
      weldedWorld3d: world3d,
      weldedFlat2d: flat2d,
      liveWeldedPos: new Float32Array(world3d),
      rawUvCopy: new Float32Array(rawUv),
      triUvCopy: triUv ? new Uint32Array(triUv) : null,
      triPosMap,
      normScratch: triPosMap ? new Float32Array(nv * 3) : null,
      weldedMobility,
      velBuf: new Float32Array(nv * 3),
      dispBuf: new Float32Array(nv * 3),
      strainColors: renderStrainColors,
      wrinkleColors: renderWrinkleColors,
      airgapColors: null,
      meanAbsStrainPct: (pStrainAbsSum / Math.max(1, nv)) * 100,
      maxStrainPct: pStrainMax * 100,
      explodeDir,
      sizeCm: [pieceSize.x * 100, pieceSize.y * 100, pieceSize.z * 100],
      pbrMat,
      clayMat,
      pieceMat,
      diagMat,
      normalMat,
    });
  }

  buildButtons(meta, arrayBuffer, bodyOffset, fileId);

  outlinesOn = !hasAnyDiffuseTex;
  btnOutline.classList.toggle('active', outlinesOn);

  allAbsStrain.sort((a, b) => a - b);
  const nS = allAbsStrain.length || 1;
  const meanAbs = allAbsStrain.reduce((acc, v) => acc + v, 0) / nS;
  let simStatus = 'unknown';
  if (rest2dCount === decodedPieces.length) simStatus = 'flat';
  else if (curvedPieces >= Math.max(1, Math.floor(decodedPieces.length * 0.5)) && (allAbsStrain[nS - 1] || 0) > 0.005) {
    simStatus = 'draped';
  }

  garmentDiag = {
    simStatus,
    meanAbsStrainPct: meanAbs * 100,
    p95StrainPct: (allAbsStrain[Math.floor(nS * 0.95)] || 0) * 100,
    maxStrainPct: (allAbsStrain[nS - 1] || 0) * 100,
    tensionPct: (tensionVerts / Math.max(1, totalVertsAll)) * 100,
    meanCurvDeg: ((curvSumFolded / Math.max(1, foldedCountAll)) * 180) / Math.PI,
    sharpFoldPct: (sharpFoldVerts / Math.max(1, foldedCountAll)) * 100,
    airGapComputed: false,
    airGapMinMm: 0,
    airGapMedianMm: 0,
    airGapP95Mm: 0,
    airGapTightPct: 0,
    airGapPenPct: 0,
  };

  floorGroup.position.y = Math.min(0, box3D.min.y - 0.005);

  morphFactor = 1.0;
  explodeFactor = 0.0;
  slMorph.value = '100';
  valMorph.textContent = '100%';
  slExplode.value = '0';
  valExplode.textContent = '0%';

  if (shadeMode === 'airgap') {
    await ensureAirGapComputed(loadToken);
    if (loadToken !== activeLoadToken) return;
  }
  applyShadeMode();
  renderPhysicsSummary(meta);
  renderPieceList();
  renderColorways(meta);
  focusCameraOnBox(box3D, 'front');

  const clientMs = Math.round(performance.now() - tClient0);
  garmentTitleEl.textContent = meta.garmentName || meta.fileName;
  const btnTxt = meta.buttonCount ? ` · ${meta.buttonCount} btns` : '';
  garmentMetaEl.textContent = `${meta.fileName} · ${meta.appVersion || 'Style3D'} · ${meta.pieceCount} pcs${btnTxt}`;
  mParse.innerHTML = `Load <strong>${Math.round(meta.parseMs)}+${clientMs} ms</strong>`;
  mTris.innerHTML = `Tris <strong>${meta.totalTris.toLocaleString()}</strong>`;
  btnAvatar.disabled = !meta.hasAvatar;
  btnAvatar.title = meta.hasAvatar ? `Toggle Avatar: ${meta.avatarName} (A)` : 'No avatar in this .sproj';

  refreshServerStats();
}

function applyShadeMode() {
  const isDiag = shadeMode === 'strain' || shadeMode === 'wrinkle' || shadeMode === 'airgap';
  for (let i = 0; i < pieceRecords.length; i++) {
    const rec = pieceRecords[i];
    const geom = rec.mesh.geometry;
    let mat = rec.pbrMat;
    if (shadeMode === 'clay') mat = rec.clayMat;
    else if (shadeMode === 'pieces') mat = rec.pieceMat;
    else if (shadeMode === 'normals') mat = rec.normalMat;
    else if (isDiag) {
      mat = rec.diagMat;
      const src =
        shadeMode === 'strain'
          ? rec.strainColors
          : shadeMode === 'wrinkle'
          ? rec.wrinkleColors
          : rec.airgapColors || rec.strainColors;
      let colAttr = geom.getAttribute('color');
      if (!colAttr || colAttr.array.length !== src.length) {
        geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(src), 3));
      } else {
        colAttr.array.set(src);
        colAttr.needsUpdate = true;
      }
    }

    if (!isDiag && geom.getAttribute('color')) {
      geom.deleteAttribute('color');
    }

    rec.mesh.material = mat;
    const isSel = i === selectedPieceIdx;
    if (mat.emissive) {
      if (isSel) {
        mat.emissive.setHex(0x234c88);
        mat.emissiveIntensity = 0.55;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
    rec.wireMesh.visible = wireframeOn || (isSel && shadeMode === 'normals');
    rec.wireMesh.material.color.setHex(isSel ? 0x5ea1ff : 0x0c111d);
    rec.wireMesh.material.opacity = isSel ? 0.65 : 0.28;
    rec.outlineLine.visible = outlinesOn && !wireframeOn;
  }
  updateLegendUI();
}

function syncPieceOutlineAndRender(rec) {
  const geom = rec.mesh.geometry;
  const posAttr = geom.getAttribute('position');
  const live = rec.liveWeldedPos;
  if (!rec.triPosMap) {
    posAttr.array.set(live);
    posAttr.needsUpdate = true;
    geom.computeVertexNormals();
  } else {
    const map = rec.triPosMap;
    const out = posAttr.array;
    const wn = rec.normScratch;
    wn.fill(0);
    for (let t = 0; t + 2 < map.length; t += 3) {
      const a = map[t], b = map[t + 1], c = map[t + 2];
      const ax = live[a * 3], ay = live[a * 3 + 1], az = live[a * 3 + 2];
      const e1x = live[b * 3] - ax, e1y = live[b * 3 + 1] - ay, e1z = live[b * 3 + 2] - az;
      const e2x = live[c * 3] - ax, e2y = live[c * 3 + 1] - ay, e2z = live[c * 3 + 2] - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      wn[a * 3] += nx; wn[a * 3 + 1] += ny; wn[a * 3 + 2] += nz;
      wn[b * 3] += nx; wn[b * 3 + 1] += ny; wn[b * 3 + 2] += nz;
      wn[c * 3] += nx; wn[c * 3 + 1] += ny; wn[c * 3 + 2] += nz;
    }
    const nv = live.length / 3;
    for (let i = 0; i < nv; i++) {
      const len = Math.hypot(wn[i * 3], wn[i * 3 + 1], wn[i * 3 + 2]);
      if (len > 1e-12) { wn[i * 3] /= len; wn[i * 3 + 1] /= len; wn[i * 3 + 2] /= len; }
      else wn[i * 3 + 2] = 1;
    }
    const normAttr = geom.getAttribute('normal');
    const nOut = normAttr ? normAttr.array : null;
    for (let i = 0; i < map.length; i++) {
      const vi = map[i] * 3;
      out[i * 3] = live[vi]; out[i * 3 + 1] = live[vi + 1]; out[i * 3 + 2] = live[vi + 2];
      if (nOut) { nOut[i * 3] = wn[vi]; nOut[i * 3 + 1] = wn[vi + 1]; nOut[i * 3 + 2] = wn[vi + 2]; }
    }
    posAttr.needsUpdate = true;
    if (normAttr) normAttr.needsUpdate = true;
  }

  const outAttr = rec.outlineLine.geometry.getAttribute('position');
  const bp = rec.boundaryPairs;
  const oArr = outAttr.array;
  for (let k = 0; k < bp.length; k++) {
    const vi = bp[k] * 3;
    oArr[k * 3] = live[vi];
    oArr[k * 3 + 1] = live[vi + 1];
    oArr[k * 3 + 2] = live[vi + 2];
  }
  outAttr.needsUpdate = true;
}

function updateMorphAndExplode() {
  const t = morphFactor;
  const inv = 1 - t;
  const exDist = explodeFactor * Math.max(0.28, garmentSize.length() * 0.42);
  for (const rec of pieceRecords) {
    const live = rec.liveWeldedPos;
    const a3 = rec.weldedWorld3d;
    const a2 = rec.weldedFlat2d;
    for (let i = 0; i < live.length; i++) {
      live[i] = a2[i] * inv + a3[i] * t;
    }
    syncPieceOutlineAndRender(rec);
    rec.mesh.geometry.computeBoundingBox();
    rec.mesh.geometry.computeBoundingSphere();
    rec.outlineLine.geometry.computeBoundingSphere();
    rec.mesh.position.copy(rec.explodeDir).multiplyScalar(exDist);
  }
  updateButtonTransforms();
}

const _tmpAvHit = new Float32Array(6);

// P1 fix: fixed-step Wind Play (frame-rate independent), scoped poke per hit piece, seam welding only at 3D drape
function stepWindPlay(nowSec) {
  if (!windPlayOn || !pieceRecords.length) return;
  const frameDt = prevWindSec > 0 ? Math.min(0.05, Math.max(0, nowSec - prevWindSec)) : 0.016;
  prevWindSec = nowSec;
  windAccumSec = Math.min(0.064, windAccumSec + frameDt);

  const FIXED_DT = 1 / 60;
  let steps = 0;
  while (windAccumSec >= FIXED_DT && steps < 2) {
    windAccumSec -= FIXED_DT;
    steps++;
    integrateWindStep(nowSec, FIXED_DT);
  }
}

function integrateWindStep(nowSec, dt) {
  const amp = windStrength * 0.042;
  const damp = 0.88;
  const springK = 22.0;
  const t = morphFactor;
  const inv = 1 - t;

  for (let p = pokeImpulses.length - 1; p >= 0; p--) {
    pokeImpulses[p].life -= dt;
    if (pokeImpulses[p].life <= 0) pokeImpulses.splice(p, 1);
  }

  for (const rec of pieceRecords) {
    const base3 = rec.weldedWorld3d;
    const base2 = rec.weldedFlat2d;
    const disp = rec.dispBuf;
    const vel = rec.velBuf;
    const mob = rec.weldedMobility;
    const ex = rec.mesh.position;
    const nV = mob.length;

    for (let i = 0; i < nV; i++) {
      const i3 = i * 3;
      const bx = base2[i3] * inv + base3[i3] * t;
      const by = base2[i3 + 1] * inv + base3[i3 + 1] * t;
      const bz = base2[i3 + 2] * inv + base3[i3 + 2] * t;
      const w = mob[i];

      const phase = nowSec * 3.1 + bx * 5.2 - by * 4.4 + bz * 3.0;
      const gust = (0.65 + 0.35 * Math.sin(nowSec * 1.15)) * amp * w;
      let targetDx = Math.sin(phase) * gust * 0.9 + gust * 0.45;
      let targetDy = Math.cos(phase * 1.3) * gust * 0.28;
      let targetDz = Math.cos(phase * 0.9 + 0.7) * gust * 1.15;

      const wx = bx + ex.x + disp[i3];
      const wy = by + ex.y + disp[i3 + 1];
      const wz = bz + ex.z + disp[i3 + 2];
      for (let p = 0; p < pokeImpulses.length; p++) {
        const pk = pokeImpulses[p];
        if (explodeFactor > 0.01 && pk.pieceIdx !== rec.idx) continue;
        const dx = wx - pk.x, dy = wy - pk.y, dz = wz - pk.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 0.045) {
          const falloff = Math.exp(-d2 / 0.012) * (pk.life / pk.maxLife) * Math.max(0.3, w);
          targetDx += pk.nx * 0.095 * falloff;
          targetDy += pk.ny * 0.095 * falloff;
          targetDz += pk.nz * 0.095 * falloff;
        }
      }

      // Clamp total target displacement for stability
      const tMag = Math.hypot(targetDx, targetDy, targetDz);
      if (tMag > 0.14) {
        const s = 0.14 / tMag;
        targetDx *= s; targetDy *= s; targetDz *= s;
      }

      vel[i3] = (vel[i3] + (targetDx - disp[i3]) * springK * dt) * damp;
      vel[i3 + 1] = (vel[i3 + 1] + (targetDy - disp[i3 + 1]) * springK * dt) * damp;
      vel[i3 + 2] = (vel[i3 + 2] + (targetDz - disp[i3 + 2]) * springK * dt) * damp;

      disp[i3] += vel[i3] * dt * 8.0;
      disp[i3 + 1] += vel[i3 + 1] * dt * 8.0;
      disp[i3 + 2] += vel[i3 + 2] * dt * 8.0;
    }
  }

  // Only enforce 3D seam welding when in 3D draped state (morph >= 0.99) and not exploded
  if (morphFactor > 0.99 && explodeFactor < 0.001) {
    for (let c = 0; c < seamClusters.length; c++) {
      const members = seamClusters[c];
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < members.length; k++) {
        const m = members[k];
        const d = pieceRecords[m.p].dispBuf;
        sx += d[m.v * 3]; sy += d[m.v * 3 + 1]; sz += d[m.v * 3 + 2];
      }
      const invM = 1 / members.length;
      sx *= invM; sy *= invM; sz *= invM;
      for (let k = 0; k < members.length; k++) {
        const m = members[k];
        const d = pieceRecords[m.p].dispBuf;
        d[m.v * 3] = sx; d[m.v * 3 + 1] = sy; d[m.v * 3 + 2] = sz;
      }
    }
  }

  const clampAvatar = avatarGroup.visible && avatarBodyBVH && morphFactor > 0.99 && explodeFactor < 0.001;
  for (const rec of pieceRecords) {
    const live = rec.liveWeldedPos;
    const base3 = rec.weldedWorld3d;
    const base2 = rec.weldedFlat2d;
    const disp = rec.dispBuf;
    const nV = rec.weldedMobility.length;
    for (let i = 0; i < nV; i++) {
      const i3 = i * 3;
      let lx = base2[i3] * inv + base3[i3] * t + disp[i3];
      let ly = base2[i3 + 1] * inv + base3[i3 + 1] * t + disp[i3 + 1];
      let lz = base2[i3 + 2] * inv + base3[i3 + 2] * t + disp[i3 + 2];
      if (clampAvatar) {
        const sd = queryBVHSignedDistance(avatarBodyBVH, lx, ly, lz, _tmpAvHit);
        if (sd < 0.002) {
          lx = _tmpAvHit[0] + _tmpAvHit[3] * 0.002;
          ly = _tmpAvHit[1] + _tmpAvHit[4] * 0.002;
          lz = _tmpAvHit[2] + _tmpAvHit[5] * 0.002;
          disp[i3] = lx - base3[i3];
          disp[i3 + 1] = ly - base3[i3 + 1];
          disp[i3 + 2] = lz - base3[i3 + 2];
        }
      }
      live[i3] = lx; live[i3 + 1] = ly; live[i3 + 2] = lz;
    }
    syncPieceOutlineAndRender(rec);
  }
  updateButtonTransforms();
}

function renderColorways(meta) {
  selColorway.innerHTML = '';
  const cws = meta?.colorways || [];
  if (cws.length <= 1) {
    colorwayWrap.style.opacity = '0.5';
    const opt = document.createElement('option');
    opt.value = '0';
    opt.textContent = cws[0]?.name || 'Default';
    selColorway.appendChild(opt);
    selColorway.disabled = true;
    return;
  }
  colorwayWrap.style.opacity = '1';
  selColorway.disabled = false;
  cws.forEach((cw, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = cw.name;
    if (i === meta.activeColorway) opt.selected = true;
    selColorway.appendChild(opt);
  });
}

// P1 fix: always apply colorway cleanly from immutable baseline fabric & baseFabricMatrix
function applyColorway(idx) {
  if (!currentMeta || !currentMeta.colorways || !currentMeta.colorways[idx]) return;
  const cw = currentMeta.colorways[idx];
  const uvMats = cw.pieceFabricMatrices || {};
  const disposed = new Set();
  for (const rec of pieceRecords) {
    const baseFab = currentMeta.fabrics?.[rec.meta.fabricId] || {};
    const override = cw.fabrics?.[rec.meta.fabricId];
    const effFab = override ? { ...baseFab, ...override } : baseFab;
    disposeMaterialClean(rec.pbrMat, disposed);
    rec.pbrMat = makeFabricMaterial(currentFileId, effFab, false);

    const effMat = uvMats[String(rec.meta.id)] || rec.baseFabricMatrix;
    const uvMmAll = computeMmUVArray(rec.rawUvCopy, Math.floor(rec.rawUvCopy.length / 3), effMat);
    const uvAttr = rec.mesh.geometry.getAttribute('uv');
    if (uvAttr) {
      if (!rec.triUvCopy) {
        uvAttr.array.set(uvMmAll.subarray(0, uvAttr.array.length));
      } else {
        const maxUvIdx = Math.floor(uvMmAll.length / 2);
        for (let i = 0; i < rec.triUvCopy.length; i++) {
          const ui = rec.triUvCopy[i];
          uvAttr.array[i * 2] = ui < maxUvIdx ? uvMmAll[ui * 2] : 0;
          uvAttr.array[i * 2 + 1] = ui < maxUvIdx ? uvMmAll[ui * 2 + 1] : 0;
        }
      }
      uvAttr.needsUpdate = true;
    }
  }
  applyShadeMode();
}

function renderPieceList() {
  pieceCountEl.textContent = String(pieceRecords.length);
  pieceListEl.innerHTML = '';
  for (const rec of pieceRecords) {
    const row = document.createElement('div');
    row.className = 'piece-item' + (rec.idx === selectedPieceIdx ? ' selected' : '') + (rec.mesh.visible ? '' : ' muted-piece');
    const hexStr = '#' + rec.swatchHex.toString(16).padStart(6, '0');
    const safeName = escapeHtml(rec.meta.name);
    row.innerHTML = `
      <span class="piece-swatch" style="background:${hexStr}"></span>
      <span class="piece-name" title="${safeName}">${safeName}</span>
      <span class="piece-tris">${rec.meta.nf}</span>
      <button class="piece-eye" title="Toggle visibility">${rec.mesh.visible ? '◉' : '○'}</button>
    `;
    row.addEventListener('click', (e) => {
      if (e.target.classList.contains('piece-eye')) {
        rec.mesh.visible = !rec.mesh.visible;
        updateButtonTransforms();
        renderPieceList();
        return;
      }
      selectPiece(rec.idx);
    });
    pieceListEl.appendChild(row);
  }
}

function selectPiece(idx) {
  selectedPieceIdx = idx;
  applyShadeMode();
  renderPieceList();
  if (idx < 0 || !pieceRecords[idx]) {
    selectedPanelEl.classList.add('hidden');
    return;
  }
  const rec = pieceRecords[idx];
  const sim = rec.meta.sim || {};
  const ph = rec.fab?.physics || {};
  selectedPanelEl.classList.remove('hidden');
  selectedInfoEl.innerHTML = `
    <div class="kv"><span class="k">Name</span><span class="v">${escapeHtml(rec.meta.name)}</span></div>
    <div class="kv"><span class="k">Fabric</span><span class="v">${escapeHtml(rec.meta.fabricName)}</span></div>
    <div class="kv"><span class="k">Mesh</span><span class="v">${rec.meta.nv} verts · ${rec.meta.nf} tris</span></div>
    <div class="kv"><span class="k">Bounds</span><span class="v">${rec.sizeCm.map((n) => n.toFixed(1)).join(' × ')} cm</span></div>
    <div class="kv"><span class="k">Piece Strain</span><span class="v">${rec.meanAbsStrainPct.toFixed(2)}% avg · ${rec.maxStrainPct.toFixed(1)}% max</span></div>
    <div class="kv"><span class="k">Layer · GSM · Bend</span><span class="v">L${sim.collisionLayer ?? 0} · ${ph.weightGsm ? Math.round(ph.weightGsm) + 'g' : '—'} · ${ph.bendingWarp ? Math.round(ph.bendingWarp) : '—'}</span></div>
  `;
}

// P1 fix: fit camera using BOTH horizontal & vertical FOV + dynamic near/far planes
function focusCameraOnBox(box, preset = 'front') {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const vFovRad = (camera.fov * Math.PI) / 180;
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * Math.max(0.4, camera.aspect));
  const widthDim = (preset === 'left' || preset === 'right') ? Math.max(size.z, 0.3) : Math.max(size.x, 0.3);
  const heightDim = Math.max(size.y, 0.3);
  const depthDim = (preset === 'left' || preset === 'right') ? size.x : size.z;

  const distV = heightDim / (2 * Math.tan(vFovRad / 2));
  const distH = widthDim / (2 * Math.tan(hFovRad / 2));
  const dist = Math.max(distV, distH) * 1.38 + depthDim * 0.5;
  const maxDim = Math.max(size.x, size.y, size.z, 0.35);

  camera.near = Math.max(0.005, dist * 0.01);
  camera.far = Math.max(40, dist * 20);
  camera.updateProjectionMatrix();
  controls.minDistance = Math.max(0.05, maxDim * 0.12);
  controls.maxDistance = Math.max(12, dist * 8);

  controls.target.copy(center);
  if (preset === 'front') camera.position.set(center.x, center.y + maxDim * 0.04, center.z + dist);
  else if (preset === 'back') camera.position.set(center.x, center.y + maxDim * 0.04, center.z - dist);
  else if (preset === 'left') camera.position.set(center.x + dist, center.y + maxDim * 0.04, center.z);
  else if (preset === 'right') camera.position.set(center.x - dist, center.y + maxDim * 0.04, center.z);
  else camera.position.set(center.x + dist * 0.4, center.y + maxDim * 0.12, center.z + dist * 0.92);
  controls.update();
}

function getActiveBoundingBox() {
  const box = new THREE.Box3();
  for (const rec of pieceRecords) {
    if (rec.mesh.visible) box.expandByObject(rec.mesh);
  }
  if (box.isEmpty()) {
    garmentGroup.traverse((o) => {
      if (o.isMesh && o.visible) box.expandByObject(o);
    });
  }
  if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(0.6, 0.8, 0.4));
  return box;
}

// P1 fix: merge ALL type===0 avatar body meshes into BVH & deduplicate concurrent avatar loads
async function loadAvatarData(showVisually = true) {
  if (!currentFileId || !currentMeta?.hasAvatar) return false;
  if (avatarLoadedForId === currentFileId) {
    if (showVisually) {
      avatarGroup.visible = true;
      btnAvatar.classList.add('active');
    }
    return true;
  }
  if (avatarInflightPromise) {
    const ok = await avatarInflightPromise;
    if (ok && showVisually && avatarLoadedForId === currentFileId) {
      avatarGroup.visible = true;
      btnAvatar.classList.add('active');
    }
    return ok;
  }

  const token = activeLoadToken;
  const reqFileId = currentFileId;
  showToast('Lazy-loading avatar mesh…');

  avatarInflightPromise = (async () => {
    try {
      const res = await apiFetch(`/api/avatar.bin?id=${encodeURIComponent(reqFileId)}&accessories=1`);
      if (!res.ok) throw new Error('Avatar load failed');
      const ab = await res.arrayBuffer();
      if (token !== activeLoadToken || reqFileId !== currentFileId) return false;

      const { meta, bodyOffset } = unpackHeaderAndBody(ab);
      clearAvatar();

      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0x454c5c,
        roughness: 0.78,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: 1.5,
        polygonOffsetUnits: 2.0,
      });
      const hairMat = new THREE.MeshStandardMaterial({
        color: 0x262a34,
        roughness: 0.85,
        metalness: 0.02,
        polygonOffset: true,
        polygonOffsetFactor: 1.5,
        polygonOffsetUnits: 2.0,
      });
      const shoeMat = new THREE.MeshStandardMaterial({
        color: 0x1c2028,
        roughness: 0.45,
        metalness: 0.15,
      });

      const m4 = new THREE.Matrix4();
      const v = new THREE.Vector3();
      const bodyPosChunks = [];
      const bodyTriChunks = [];
      let bodyVertOffset = 0;
      let totalBodyPosFloats = 0;
      let totalBodyTriInts = 0;

      for (const m of meta.meshes) {
        const rawPos = sliceView(ab, bodyOffset, m.buffers.pos, Float32Array);
        const tri = sliceView(ab, bodyOffset, m.buffers.tri, Uint32Array);
        m4.fromArray(m.matrix);
        const pos = new Float32Array(rawPos.length);
        for (let i = 0; i < rawPos.length / 3; i++) {
          v.set(rawPos[i * 3], rawPos[i * 3 + 1], rawPos[i * 3 + 2]).applyMatrix4(m4).multiplyScalar(MM_TO_M);
          pos[i * 3] = v.x;
          pos[i * 3 + 1] = v.y;
          pos[i * 3 + 2] = v.z;
        }
        const triCopy = new Uint32Array(tri);
        if (m.type === 0) {
          bodyPosChunks.push(pos);
          const shiftedTri = new Uint32Array(triCopy.length);
          for (let i = 0; i < triCopy.length; i++) shiftedTri[i] = triCopy[i] + bodyVertOffset;
          bodyTriChunks.push(shiftedTri);
          bodyVertOffset += pos.length / 3;
          totalBodyPosFloats += pos.length;
          totalBodyTriInts += shiftedTri.length;
        }

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geom.setIndex(new THREE.BufferAttribute(triCopy, 1));
        geom.computeVertexNormals();
        const mat = m.type === 1 ? hairMat.clone() : m.type === 2 ? shoeMat.clone() : bodyMat.clone();
        const mesh = new THREE.Mesh(geom, mat);
        mesh.receiveShadow = true;
        avatarGroup.add(mesh);
      }
      bodyMat.dispose();
      hairMat.dispose();
      shoeMat.dispose();

      if (totalBodyPosFloats > 0 && totalBodyTriInts > 0) {
        const mergedPos = new Float32Array(totalBodyPosFloats);
        let pCur = 0;
        for (const ch of bodyPosChunks) { mergedPos.set(ch, pCur); pCur += ch.length; }
        const mergedTri = new Uint32Array(totalBodyTriInts);
        let tCur = 0;
        for (const ch of bodyTriChunks) { mergedTri.set(ch, tCur); tCur += ch.length; }
        avatarBodyBVH = buildAvatarBVH(mergedPos, mergedTri);
      }

      avatarLoadedForId = reqFileId;
      avatarGroup.visible = showVisually;
      btnAvatar.classList.toggle('active', showVisually);
      showToast(`Avatar loaded (${meta.parseMs} ms)`, 1600);
      refreshServerStats();
      return true;
    } catch (err) {
      showToast('Avatar error: ' + err.message, 3000);
      return false;
    } finally {
      avatarInflightPromise = null;
    }
  })();

  return avatarInflightPromise;
}

async function toggleAvatar() {
  if (!currentFileId || !currentMeta?.hasAvatar) return;
  if (avatarLoadedForId === currentFileId) {
    avatarGroup.visible = !avatarGroup.visible;
    btnAvatar.classList.toggle('active', avatarGroup.visible);
    return;
  }
  await loadAvatarData(true);
}

let activeShadeToken = 0;

async function setShadeMode(mode) {
  const token = activeLoadToken;
  const shadeReq = ++activeShadeToken;
  if (mode === 'airgap') {
    const ok = await ensureAirGapComputed(token);
    if (!ok || token !== activeLoadToken || shadeReq !== activeShadeToken) return;
  }
  shadeMode = mode;
  document.querySelectorAll('[data-shade]').forEach((b) => b.classList.toggle('active', b.dataset.shade === mode));
  applyShadeMode();
}

function beginNewLoad() {
  if (activeAbortController) activeAbortController.abort();
  activeAbortController = new AbortController();
  return { token: ++activeLoadToken, signal: activeAbortController.signal };
}

async function loadById(fileId) {
  const { token, signal } = beginNewLoad();
  showToast('Parsing .sproj natively…');
  try {
    const res = await apiFetch(`/api/garment.bin?id=${encodeURIComponent(fileId)}`, { signal });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || 'Failed to load .sproj');
    }
    const ab = await res.arrayBuffer();
    if (token !== activeLoadToken) return;
    await loadSprojBundle(fileId, ab, token);
    if (token === activeLoadToken) hideToast();
  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (token === activeLoadToken) showToast('Error: ' + err.message, 4000);
  }
}

async function loadLocalFile(file) {
  const { token, signal } = beginNewLoad();
  const low = file.name.toLowerCase();
  if (low.endsWith('.sproj')) {
    showToast(`Parsing ${file.name}…`);
    try {
      const res = await apiFetch(`/api/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
        signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || 'Upload parse failed');
      }
      const fid = res.headers.get('X-File-Id') || 'upload';
      const ab = await res.arrayBuffer();
      if (token !== activeLoadToken) return;
      await loadSprojBundle(fid, ab, token);
      await refreshFileList(fid);
      if (token === activeLoadToken) hideToast();
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (token === activeLoadToken) showToast('Error: ' + err.message, 4000);
    }
    return;
  }

  if (file.size > MAX_EXTERNAL_FILE_BYTES) {
    showToast(`File exceeds ${MAX_EXTERNAL_FILE_BYTES / (1024 * 1024)} MB limit`, 3500);
    return;
  }

  const blobUrl = URL.createObjectURL(file);
  showToast(`Loading ${file.name}…`);
  try {
    // P0 fix: block all remote/external URIs in GLTFLoader!
    const mgr = new THREE.LoadingManager();
    mgr.setURLModifier((url) => {
      if (url === blobUrl || url.startsWith('data:') || url.startsWith('blob:')) return url;
      throw new Error(`Blocked external URI in 3D file: ${url}`);
    });

    let obj;
    if (low.endsWith('.glb') || low.endsWith('.gltf')) {
      const gltf = await new GLTFLoader(mgr).loadAsync(blobUrl);
      obj = gltf.scene;
    } else if (low.endsWith('.obj')) {
      obj = await new OBJLoader(mgr).loadAsync(blobUrl);
    } else {
      throw new Error('Supported formats: .sproj, self-contained .glb/.gltf, .obj');
    }
    if (token !== activeLoadToken) return;

    clearGarment();
    clearAvatar();
    currentFileId = null;
    currentMeta = null;
    hasExternalMesh = true;
    simBadgeEl.classList.add('hidden');
    legendCardEl.classList.add('hidden');
    physStatusTagEl.textContent = 'EXTERNAL';
    physicsSummaryEl.innerHTML = '<div class="kv"><span class="k">Source</span><span class="v">External 3D mesh</span></div>';
    renderColorways(null);

    let tris = 0;
    obj.traverse((c) => {
      if (c.isMesh) {
        c.castShadow = true;
        c.receiveShadow = true;
        // P2 fix: support multi-material arrays properly
        if (Array.isArray(c.material)) {
          for (const m of c.material) { if (m) m.side = THREE.DoubleSide; }
        } else if (c.material) {
          c.material.side = THREE.DoubleSide;
        }
        const idx = c.geometry.getIndex();
        tris += idx ? idx.count / 3 : (c.geometry.getAttribute('position')?.count || 0) / 3;
      }
    });
    garmentGroup.add(obj);
    const box = new THREE.Box3().setFromObject(obj);
    floorGroup.position.y = Math.min(0, box.min.y - 0.005);
    focusCameraOnBox(box, 'front');
    garmentTitleEl.textContent = file.name;
    garmentMetaEl.textContent = 'Self-contained browser mesh';
    mTris.innerHTML = `Tris <strong>${Math.round(tris).toLocaleString()}</strong>`;
    mParse.innerHTML = `Load <strong>client</strong>`;
    pieceCountEl.textContent = '0';
    pieceListEl.innerHTML = '<div style="color:var(--muted);font-size:11px;padding:6px;">Loaded non-.sproj 3D mesh</div>';
    btnAvatar.disabled = true;
    hideToast();
  } catch (err) {
    if (token === activeLoadToken) showToast('Error: ' + err.message, 4000);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function refreshFileList(selectId = null) {
  const res = await apiFetch('/api/files');
  const data = await res.json();
  fileSelect.innerHTML = '';
  if (!data.files.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Drop a .sproj file or click Open…';
    fileSelect.appendChild(opt);
  } else {
    for (const f of data.files) {
      const opt = document.createElement('option');
      opt.value = f.id;
      const mb = (f.sizeBytes / (1024 * 1024)).toFixed(1);
      opt.textContent = `${f.name} (${mb} MB)`;
      if (selectId && f.id === selectId) opt.selected = true;
      fileSelect.appendChild(opt);
    }
  }
  mRss.innerHTML = `Server <strong>${formatRss(data.rssMb)}</strong>`;
  return data.files;
}

async function refreshServerStats() {
  try {
    const res = await apiFetch('/api/stats');
    const data = await res.json();
    mRss.innerHTML = `Server <strong>${formatRss(data.rssMb)}</strong>`;
  } catch {}
}

function setLightingPreset(preset) {
  if (preset === 'contrast') {
    keyLight.intensity = 2.25;
    keyLight.color.setHex(0xffffff);
    keyLight.position.set(2.8, 3.2, 1.4);
    fillLight.intensity = 0.25;
    rimLight.intensity = 1.35;
    hemiLight.intensity = 0.3;
  } else if (preset === 'warm') {
    keyLight.intensity = 1.65;
    keyLight.color.setHex(0xffebd2);
    keyLight.position.set(2.0, 3.4, 2.6);
    fillLight.intensity = 0.55;
    rimLight.intensity = 0.7;
    hemiLight.intensity = 0.55;
  } else {
    keyLight.intensity = 1.55;
    keyLight.color.setHex(0xfffaf2);
    keyLight.position.set(2.2, 3.6, 2.8);
    fillLight.intensity = 0.65;
    rimLight.intensity = 0.85;
    hemiLight.intensity = 0.55;
  }
}

// B2 + P1: Safe GLB export checking visible meshes, handling Normals mode, preventing overlap
function exportGLB() {
  if (isExporting) return;
  const hasVisiblePieces = pieceRecords.some((r) => r.mesh.visible);
  if (!hasVisiblePieces && !hasExternalMesh) {
    showToast('No visible garment mesh to export', 2200);
    return;
  }

  isExporting = true;
  showToast('Exporting compact .glb…');

  const isDiag = shadeMode === 'strain' || shadeMode === 'wrinkle' || shadeMode === 'airgap';
  const prevStageRotY = stageGroup.rotation.y;
  const savedPieces = [];

  stageGroup.rotation.y = 0;
  for (const rec of pieceRecords) {
    const geom = rec.mesh.geometry;
    const prevMat = rec.mesh.material;
    const prevCol = geom.getAttribute('color') || null;
    // P1 fix: MeshNormalMaterial lacks .color required by GLTFExporter — swap to pbrMat during export
    const exportMat = prevMat === rec.normalMat ? rec.pbrMat : prevMat;
    savedPieces.push({
      rec,
      prevMat,
      wireVis: rec.wireMesh.visible,
      outVis: rec.outlineLine.visible,
      emissiveHex: exportMat?.emissive ? exportMat.emissive.getHex() : 0,
      emissiveInt: exportMat?.emissive ? exportMat.emissiveIntensity : 0,
      prevCol,
    });
    rec.mesh.material = exportMat;
    rec.wireMesh.visible = false;
    rec.outlineLine.visible = false;
    if (exportMat?.emissive) {
      exportMat.emissive.setHex(0x000000);
      exportMat.emissiveIntensity = 0;
    }

    if (!isDiag) {
      if (prevCol) geom.deleteAttribute('color');
    } else if (prevCol) {
      const lin = new Float32Array(prevCol.array.length);
      const tmpC = new THREE.Color();
      for (let i = 0; i < lin.length; i += 3) {
        tmpC.setRGB(prevCol.array[i], prevCol.array[i + 1], prevCol.array[i + 2], THREE.SRGBColorSpace);
        lin[i] = tmpC.r; lin[i + 1] = tmpC.g; lin[i + 2] = tmpC.b;
      }
      geom.setAttribute('color', new THREE.BufferAttribute(lin, 3));
    }
  }

  const restoreState = () => {
    isExporting = false;
    stageGroup.rotation.y = prevStageRotY;
    for (const s of savedPieces) {
      s.rec.mesh.material = s.prevMat;
      s.rec.wireMesh.visible = s.wireVis;
      s.rec.outlineLine.visible = s.outVis;
      const m = s.rec.mesh.material;
      if (m?.emissive) {
        m.emissive.setHex(s.emissiveHex);
        m.emissiveIntensity = s.emissiveInt;
      }
      if (s.prevCol) s.rec.mesh.geometry.setAttribute('color', s.prevCol);
      else s.rec.mesh.geometry.deleteAttribute('color');
    }
  };

  const exporter = new GLTFExporter();
  exporter.parse(
    garmentGroup,
    (glb) => {
      restoreState();
      const blob = new Blob([glb], { type: 'model/gltf-binary' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const base = (currentMeta?.garmentName || 'garment').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
      a.download = `${base}.glb`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      showToast(`Exported ${base}.glb (${(blob.size / 1024).toFixed(0)} KB)`, 2400);
    },
    (err) => {
      restoreState();
      showToast('Export failed: ' + err.message, 3000);
    },
    { binary: true }
  );
}

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos = { x: 0, y: 0 };

canvas.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 4) return;
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const targets = pieceRecords.filter((r) => r.mesh.visible).map((r) => r.mesh);
  const hits = raycaster.intersectObjects(targets, false);
  if (hits.length) {
    const hit = hits[0];
    const hitPieceIdx = hit.object.userData.pieceIdx;
    if (windPlayOn) {
      const dir = raycaster.ray.direction.clone().normalize();
      const gPt = garmentGroup.worldToLocal(hit.point.clone());
      const invQ = stageGroup.quaternion.clone().invert();
      dir.applyQuaternion(invQ);
      if (pokeImpulses.length >= 8) pokeImpulses.shift();
      pokeImpulses.push({ pieceIdx: hitPieceIdx, x: gPt.x, y: gPt.y, z: gPt.z, nx: dir.x, ny: dir.y, nz: dir.z, life: 0.75, maxLife: 0.75 });
    }
    selectPiece(hitPieceIdx);
  } else {
    selectPiece(-1);
  }
});

// UI Wiring
fileSelect.addEventListener('change', () => {
  if (fileSelect.value) loadById(fileSelect.value);
});
document.getElementById('btn-open-file').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) loadLocalFile(fileInput.files[0]);
  fileInput.value = '';
});

document.querySelectorAll('[data-shade]').forEach((btn) => {
  btn.addEventListener('click', () => setShadeMode(btn.dataset.shade));
});

btnWire.addEventListener('click', () => {
  wireframeOn = !wireframeOn;
  btnWire.classList.toggle('active', wireframeOn);
  applyShadeMode();
});
btnOutline.addEventListener('click', () => {
  outlinesOn = !outlinesOn;
  btnOutline.classList.toggle('active', outlinesOn);
  applyShadeMode();
});
btnAvatar.addEventListener('click', toggleAvatar);
btnWind.addEventListener('click', () => {
  windPlayOn = !windPlayOn;
  btnWind.classList.toggle('active', windPlayOn);
  prevWindSec = 0;
  windAccumSec = 0;
  if (windPlayOn) ensureSeamClustersBuilt();
  for (const rec of pieceRecords) {
    rec.mesh.frustumCulled = !windPlayOn;
    rec.outlineLine.frustumCulled = !windPlayOn;
  }
  if (!windPlayOn) {
    pokeImpulses.length = 0;
    for (const rec of pieceRecords) {
      rec.velBuf.fill(0);
      rec.dispBuf.fill(0);
    }
    updateMorphAndExplode();
  } else {
    showToast('Wind Play ON — click cloth to poke!', 2000);
  }
});
btnSpin.addEventListener('click', () => {
  autoSpin = !autoSpin;
  btnSpin.classList.toggle('active', autoSpin);
});

document.querySelectorAll('[data-cam]').forEach((btn) => {
  btn.addEventListener('click', () => {
    focusCameraOnBox(getActiveBoundingBox(), btn.dataset.cam);
  });
});

slMorph.addEventListener('input', () => {
  morphFactor = Number(slMorph.value) / 100;
  valMorph.textContent = `${slMorph.value}%`;
  updateMorphAndExplode();
});
slExplode.addEventListener('input', () => {
  explodeFactor = Number(slExplode.value) / 100;
  valExplode.textContent = `${slExplode.value}%`;
  updateMorphAndExplode();
});
slWind.addEventListener('input', () => {
  windStrength = Number(slWind.value) / 100;
  valWind.textContent = `${slWind.value}%`;
  if (!windPlayOn && windStrength > 0) {
    btnWind.click();
  }
});

selLight.addEventListener('change', () => setLightingPreset(selLight.value));
selColorway.addEventListener('change', () => applyColorway(Number(selColorway.value)));
document.getElementById('btn-export-glb').addEventListener('click', exportGLB);

document.getElementById('btn-solo-piece').addEventListener('click', () => {
  if (selectedPieceIdx < 0) return;
  for (const r of pieceRecords) r.mesh.visible = r.idx === selectedPieceIdx;
  updateButtonTransforms();
  renderPieceList();
});
document.getElementById('btn-focus-piece').addEventListener('click', () => {
  if (selectedPieceIdx < 0) return;
  const box = new THREE.Box3().setFromObject(pieceRecords[selectedPieceIdx].mesh);
  focusCameraOnBox(box, 'front');
});
document.getElementById('btn-clear-sel').addEventListener('click', () => selectPiece(-1));
document.getElementById('btn-show-all').addEventListener('click', () => {
  for (const r of pieceRecords) r.mesh.visible = true;
  updateButtonTransforms();
  renderPieceList();
});

// P1 fix: never hijack Space when interactive controls have focus
window.addEventListener('keydown', (e) => {
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.key === ' ' && tag === 'BUTTON') return;
  const k = e.key.toLowerCase();
  if (k === '1') focusCameraOnBox(getActiveBoundingBox(), 'front');
  else if (k === '2') focusCameraOnBox(getActiveBoundingBox(), 'back');
  else if (k === '3') focusCameraOnBox(getActiveBoundingBox(), 'left');
  else if (k === '4') focusCameraOnBox(getActiveBoundingBox(), 'right');
  else if (k === 'r') focusCameraOnBox(getActiveBoundingBox(), 'reset');
  else if (k === 'w') btnWire.click();
  else if (k === 'o') btnOutline.click();
  else if (k === 'a') toggleAvatar();
  else if (k === 's') setShadeMode('strain');
  else if (k === 'k') setShadeMode('wrinkle');
  else if (k === 'g') setShadeMode('airgap');
  else if (k === 'p') btnWind.click();
  else if (e.key === ' ') { e.preventDefault(); btnSpin.click(); }
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropOverlay.classList.remove('hidden');
});
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.add('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add('hidden');
  const f = e.dataTransfer?.files?.[0];
  if (f) loadLocalFile(f);
});

function onResize() {
  const wrap = document.getElementById('viewport-wrap');
  const w = wrap.clientWidth || window.innerWidth;
  const h = wrap.clientHeight || window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
window.addEventListener('resize', onResize);
onResize();

let frames = 0;
let lastFpsTime = performance.now();
function animate() {
  requestAnimationFrame(animate);
  const nowSec = performance.now() * 0.001;
  if (windPlayOn) stepWindPlay(nowSec);
  if (autoSpin) {
    stageGroup.rotation.y += 0.008;
  }
  controls.update();
  renderer.render(scene, camera);

  frames++;
  const now = performance.now();
  if (now - lastFpsTime >= 600) {
    const fps = Math.round((frames * 1000) / (now - lastFpsTime));
    mFps.innerHTML = `FPS <strong>${fps}</strong>`;
    frames = 0;
    lastFpsTime = now;
  }
}
animate();

(async function init() {
  try {
    const files = await refreshFileList();
    if (files.length > 0) {
      await loadById(files[0].id);
    }
  } catch (err) {
    showToast('Init error: ' + err.message, 4000);
  }
})();
