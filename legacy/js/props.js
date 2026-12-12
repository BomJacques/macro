import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { patchMaterial, U } from './shaderlib.js';
import { mulberry32, smoothstep, clamp } from './noise.js';
import { N, baseHeight, addCollider, grassDensity, POND, OAK, SPAWN, ANTHILL, moss } from './world.js';
import { barkMaterial } from './trees.js';

export const stalks = [];   // climbable: {pts:[V3], r, top:V3, kind, food?}
export const foods = [];    // {p:V3, kind, value, alive, respawn, onEat()}

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const rng = mulberry32(4242);
const R = (a, b) => a + (b - a) * rng();

// ---------- generic helpers ----------
function colorize(g, fn) {
  const p = g.attributes.position, n = p.count;
  const c = new Float32Array(n * 3), v = new THREE.Vector3(), col = new THREE.Color();
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(p, i); fn(v, col, i); c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function bumpNormalGLSL(name, k = 1) {
  return `{
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
    float bx = dFdx(${name}), by = dFdy(${name});
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1);
    normal = normalize(abs(det)*normal - sign(det)*(bx*r1 + by*r2)*${k.toFixed(2)});
  }`;
}
function strip(g) { // keep only position/normal/color/uv for merging
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color', 'uv'].includes(k)) g.deleteAttribute(k);
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.attributes.color) colorize(g, (v, c) => c.setRGB(1, 1, 1));
  return g.index ? g.toNonIndexed() : g;
}

// ---------- rocks ----------
function rockShape(dir, seed) {
  return 1 + 0.2 * N.n3(dir.x * 1.1 + seed, dir.y * 1.1, dir.z * 1.1) + 0.07 * N.n3(dir.x * 3 + seed, dir.y * 3, dir.z * 3) + 0.025 * N.n3(dir.x * 8 + seed, dir.y * 8, dir.z * 8);
}
const rockMat = patchMaterial(new THREE.MeshStandardMaterial({ roughness: 0.82, vertexColors: true }), {
  key: 'rock',
  frag: {
    color: `
      vec3 wp = vWorldPos;
      float spk = vnoise3(wp*3.5); float spk2 = step(0.78, vnoise3(wp*9.0));
      vec3 base = diffuseColor.rgb * (0.75 + 0.5*fbm3(wp*0.15));
      base = mix(base, vec3(0.85,0.83,0.78), spk2*0.5);
      base *= 0.85 + 0.25*spk;
      float crack = smoothstep(0.03, 0.0, abs(fbm3(wp*0.08)-0.5));
      base *= 1.0 - crack*0.6;
      float up = clamp(dot(normalize(vNormalW), vec3(0,1,0)), 0.0, 1.0);
      float lichY = smoothstep(0.6, 0.72, fbm3(wp*0.25 + 3.0)) * up;
      float lichO = smoothstep(0.66, 0.74, fbm3(wp*0.4 + 9.0));
      float mossM = smoothstep(0.5, 0.75, fbm3(wp*0.1)) * smoothstep(0.2, 0.9, up + (1.0 - clamp((wp.y - vRockBase)*0.08,0.0,1.0)));
      base = mix(base, vec3(0.55,0.58,0.32), lichY*0.85);
      base = mix(base, vec3(0.62,0.32,0.08), lichO*0.7);
      base = mix(base, vec3(0.08,0.17,0.03)*(0.7+0.6*vnoise3(wp*6.0)), mossM);
      diffuseColor.rgb = base;
      float gB = spk*0.15 + crack*-0.4 + vnoise3(wp*20.0)*0.05 + mossM*vnoise3(wp*12.0)*0.3 + lichY*0.08;
    `,
    head: `varying vec3 vNormalW; varying float vRockBase;`,
    normal: bumpNormalGLSL('gB', 1.2),
  },
  vertex: {
    head: `varying vec3 vNormalW; varying float vRockBase;`,
    position: `#include <begin_vertex>
      vNormalW = normalize(mat3(modelMatrix) * normal);
      #ifdef USE_INSTANCING
      vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
      #endif
      vRockBase = modelMatrix[3].y;`,
  },
});

function makeRock(x, z, rx, ry, rz, seed, tint) {
  const g = new THREE.IcosahedronGeometry(1, rx > 15 ? 5 : 3);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    v.multiplyScalar(rockShape(v, seed));
    p.setXYZ(i, v.x * rx, v.y * ry, v.z * rz);
  }
  g.computeVertexNormals();
  colorize(g, (vv, c) => c.setRGB(tint[0], tint[1], tint[2]));
  const sink = ry * 0.35;
  const cy = baseHeight(x, z) - sink;
  const mesh = new THREE.Mesh(g, rockMat);
  mesh.position.set(x, cy, z);
  mesh.castShadow = true; mesh.receiveShadow = true;
  const dir = new THREE.Vector3();
  addCollider({
    x, z, r: Math.max(rx, rz) * 1.35, kind: 'rock', noGrass: true, footR: Math.max(rx, rz) * 1.0,
    height(px, pz) {
      const lx = (px - x) / rx, lz = (pz - z) / rz;
      let y = 0.6;
      for (let k = 0; k < 5; k++) {
        dir.set(lx, y, lz).normalize();
        const r = rockShape(dir, seed);
        const q = r * r - lx * lx - lz * lz;
        if (q <= 0) return -Infinity;
        y = Math.sqrt(q);
      }
      return cy + y * ry;
    },
  });
  return mesh;
}

// ---------- materials ----------
const vcolMat = (opts = {}) => patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: opts.rough ?? 0.6, metalness: opts.metal ?? 0, side: opts.side ?? THREE.FrontSide }), { key: 'vc' + (opts.key || ''), translucency: opts.trans || 0, transTint: opts.tint, frag: opts.frag, vertex: opts.vertex });

const plantVertexSway = {
  head: ``,
  position: `#include <begin_vertex>
    { vec4 ip = vec4(0.0,0.0,0.0,1.0);
      #ifdef USE_INSTANCING
      ip = instanceMatrix * ip;
      #endif
      float hgt = max(position.y, 0.0);
      float sw = (sin(uTime*1.4 + ip.x*0.05 + ip.z*0.07)*0.6 + sin(uTime*2.9 + ip.z*0.11)*0.25)*uWindStrength;
      transformed.x += sw * hgt*hgt * 0.004; transformed.z += sw * hgt*hgt*0.0025; }`,
};

// ---------- plants ----------
function heartLeaflet(len, wid) {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(wid * 0.6, len * 0.1, wid * 0.75, len * 0.75, wid * 0.32, len);
  s.quadraticCurveTo(wid * 0.1, len * 1.02, 0, len * 0.86);
  s.quadraticCurveTo(-wid * 0.1, len * 1.02, -wid * 0.32, len);
  s.bezierCurveTo(-wid * 0.75, len * 0.75, -wid * 0.6, len * 0.1, 0, 0);
  const g = new THREE.ShapeGeometry(s, 8);
  // cup slightly
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, -(x * x) * 0.12 + y * 0.05); }
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  colorize(g, (v, c) => {
    const ax = Math.abs(v.x) / wid, ay = -v.z / len;
    const chevron = Math.abs(ay - 0.45 - ax * 0.6) < 0.06 ? 1 : 0;
    const vein = Math.abs(v.x) < 0.04 ? 1 : 0;
    c.setRGB(0.07, 0.2, 0.035).lerp(new THREE.Color(0.28, 0.42, 0.18), chevron * 0.7 + vein * 0.3);
  });
  return g;
}
function cloverGeometry(h) {
  const parts = [];
  const stem = new THREE.CylinderGeometry(0.06, 0.08, h, 5, 4); stem.translate(0, h / 2, 0);
  colorize(stem, (v, c) => c.setRGB(0.15, 0.25, 0.08));
  parts.push(strip(stem));
  for (let k = 0; k < 3; k++) {
    const l = heartLeaflet(1.6, 1.4);
    l.rotateX(0.25);
    l.rotateY(k * Math.PI * 2 / 3);
    l.translate(0, h, 0);
    parts.push(strip(l));
  }
  return mergeGeometries(parts);
}
function dandelionLeaf(len) {
  const s = new THREE.Shape();
  const pts = [];
  const teeth = 6;
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const w = Math.sin(t * Math.PI) * 2.2 * (1 - t * 0.3) * (0.55 + 0.45 * Math.abs(Math.sin(t * teeth * Math.PI)));
    pts.push([w, t * len]);
  }
  s.moveTo(0, 0);
  pts.forEach(([w, y]) => s.lineTo(w, y));
  for (let i = pts.length - 1; i >= 0; i--) s.lineTo(-pts[i][0], pts[i][1]);
  const g = new THREE.ShapeGeometry(s, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, Math.sin(y / len * Math.PI) * len * 0.12 - x * x * 0.06); }
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  colorize(g, (v, c) => { const mid = Math.abs(v.x) < 0.12; c.setRGB(mid ? 0.32 : 0.08, mid ? 0.38 : 0.22, mid ? 0.2 : 0.04); });
  return g;
}
function flowerHead(clock) {
  const parts = [];
  if (!clock) {
    // layered florets forming a dome
    for (let layer = 0; layer < 5; layer++) {
      const n = 26 + layer * 6, len = 1.9 - layer * 0.3, tilt = 0.2 + layer * 0.28;
      for (let i = 0; i < n; i++) {
        const f = new THREE.PlaneGeometry(0.22, len, 1, 2);
        f.translate(0, len / 2, 0);
        const p = f.attributes.position; for (let k = 0; k < p.count; k++) p.setZ(k, -p.getY(k) * p.getY(k) * 0.08);
        f.rotateX(-Math.PI / 2 + tilt);
        f.rotateY(i / n * Math.PI * 2 + layer * 0.3);
        f.translate(0, layer * 0.18, 0);
        f.computeVertexNormals();
        colorize(f, (v, c) => c.setRGB(1.0, 0.62 + layer * 0.03, 0.02));
        parts.push(strip(f));
      }
    }
    const cup = new THREE.SphereGeometry(0.7, 8, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2); colorize(cup, (v, c) => c.setRGB(0.12, 0.25, 0.06));
    parts.push(strip(cup));
  } else {
    // seed clock: pappus filaments with seeds
    const n = 140;
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 1.7, r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.39996;
      const d = V(Math.cos(a) * r, y, Math.sin(a) * r);
      const stalk = new THREE.CylinderGeometry(0.015, 0.015, 2.4, 3); stalk.translate(0, 1.2, 0);
      const para = new THREE.ConeGeometry(0.55, 0.15, 7, 1, true); para.rotateX(Math.PI); para.translate(0, 2.4, 0);
      colorize(stalk, (v, c) => c.setRGB(0.9, 0.9, 0.85)); colorize(para, (v, c) => c.setRGB(1.3, 1.3, 1.25));
      const g = mergeGeometries([strip(stalk), strip(para)]);
      const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d);
      g.applyQuaternion(q); g.translate(d.x * 0.4, d.y * 0.4, d.z * 0.4);
      parts.push(g);
    }
    const core = new THREE.SphereGeometry(0.45, 8, 6); colorize(core, (v, c) => c.setRGB(0.25, 0.18, 0.1)); parts.push(strip(core));
  }
  return mergeGeometries(parts);
}

// ---------- scatter helper: instanced meshes grouped by cell for culling ----------
function scatter(scene, geo, mat, items, cell = 400, cast = true) {
  const groups = new Map();
  for (const it of items) {
    const k = Math.floor(it.p.x / cell) + ',' + Math.floor(it.p.z / cell);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const meshes = [];
  const m4 = new THREE.Matrix4();
  for (const list of groups.values()) {
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => { m4.compose(it.p, it.q, it.s); im.setMatrixAt(i, m4); it.mesh = im; it.index = i; });
    im.castShadow = cast; im.receiveShadow = true;
    im.computeBoundingSphere();
    scene.add(im); meshes.push(im);
  }
  return meshes;
}
const qY = (a, tx = 0, tz = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(tx, a, tz));
const S = (s) => V(s, s, s);

export class Props {
  constructor(scene, envNear) {
    this.scene = scene;
    this.anims = [];
    this._rocks(scene);
    this._twigs(scene);
    this._plants(scene);
    this._litter(scene);
    this._rubbish(scene);
    this._mushrooms(scene);
    this._water(scene);
    this._web(scene);
    this._anthill(scene);
  }

  _rocks(scene) {
    const tints = [[0.42, 0.4, 0.37], [0.5, 0.45, 0.38], [0.36, 0.36, 0.38], [0.55, 0.5, 0.42]];
    // hero boulder near spawn
    scene.add(makeRock(SPAWN.x - 70, SPAWN.z + 95, 48, 38, 40, 3.3, tints[0]));
    const spots = [[150, -60, 18], [-180, -120, 26], [90, 220, 12], [-300, 120, 20], [600, 120, 34], [-700, -300, 40], [350, -560, 22], [-120, 520, 16], [900, -200, 30], [-950, 700, 45], [1300, 300, 28], [-1300, -100, 36]];
    spots.forEach(([x, z, r], i) => scene.add(makeRock(x, z, r, r * R(0.55, 0.85), r * R(0.75, 1.1), i * 7.1, tints[i % 4])));
    // pond-side stones
    for (let i = 0; i < 9; i++) {
      const a = R(0, 6.28), d = POND.r * R(0.95, 1.25);
      const r = R(4, 12);
      scene.add(makeRock(POND.x + Math.cos(a) * d, POND.z + Math.sin(a) * d, r, r * 0.6, r * 0.9, 50 + i, tints[i % 4]));
    }
    // pebbles (walkable, instanced) 1..6 cm
    const g = new THREE.IcosahedronGeometry(1, 3);
    const p = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); v.multiplyScalar(1 + N.n3(v.x * 1.5, v.y * 1.5, v.z * 1.5) * 0.12); p.setXYZ(i, v.x, v.y, v.z); }
    g.computeVertexNormals();
    const tintAttr = [];
    const items = [];
    for (let i = 0; i < 700; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.7) * 1400;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      const sr = R(0.8, 3.2) * (rng() < 0.1 ? 1.8 : 1);
      const rx = sr * R(0.8, 1.2), ry = sr * R(0.45, 0.7), rz = sr * R(0.8, 1.2);
      const cy = baseHeight(x, z) - ry * 0.25;
      const yaw = R(0, 6.28);
      items.push({ p: V(x, cy, z), q: qY(yaw), s: V(rx, ry, rz) });
      const c = R(0.3, 0.62); tintAttr.push(c * R(0.95, 1.08), c, c * R(0.85, 1.0));
      const cs = Math.cos(-yaw), sn = Math.sin(-yaw);
      addCollider({
        x, z, r: Math.max(rx, rz) * 1.05, kind: 'pebble', noGrass: sr > 2, footR: Math.max(rx, rz),
        height(px, pz) {
          const dx = px - x, dz = pz - z;
          const lx = (dx * cs - dz * sn) / rx, lz = (dx * sn + dz * cs) / rz;
          const q = 1 - lx * lx - lz * lz; if (q <= 0) return -Infinity;
          return cy + ry * Math.sqrt(q);
        },
      });
    }
    const meshes = scatter(scene, g, rockMat, items, 500, true);
    // per-instance colors
    const col = new THREE.Color();
    items.forEach((it, i) => { col.setRGB(tintAttr[i * 3], tintAttr[i * 3 + 1], tintAttr[i * 3 + 2]); it.mesh.setColorAt(it.index, col); });
    // rockMat uses vertexColors; pebble geometry needs color attr of white so instanceColor works
    colorize(g, (vv, c) => c.setRGB(1, 1, 1));
  }

  _twigs(scene) {
    const bark = barkMaterial([0.2, 0.15, 0.1]);
    const geos = [];
    const add = (x, z, len, rad, yaw) => {
      const pts = [], rs = [];
      const n = Math.max(4, Math.round(len / 6));
      let px = x, pz = z, a = yaw;
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const r = rad * (1 - 0.4 * t);
        const y = baseHeight(px, pz) + r * 0.8;
        pts.push(V(px, y, pz)); rs.push(r);
        a += (rng() - 0.5) * 0.25;
        px += Math.cos(a) * len / n; pz += Math.sin(a) * len / n;
      }
      // fix y: keep straight-ish between heights (twig rests on high points)
      const g = tubeSimple(pts, rs, 8);
      geos.push(g);
      for (let i = 0; i < pts.length - 1; i++) {
        const A = pts[i], B = pts[i + 1], ra = rs[i], rb = rs[i + 1];
        const cx = (A.x + B.x) / 2, cz = (A.z + B.z) / 2;
        const half = A.distanceTo(B) / 2 + Math.max(ra, rb);
        addCollider({
          x: cx, z: cz, r: half + 1, kind: 'twig',
          height(qx, qz) {
            const dx = B.x - A.x, dz = B.z - A.z, L2 = dx * dx + dz * dz;
            const t = clamp(((qx - A.x) * dx + (qz - A.z) * dz) / L2, 0, 1);
            const ex = A.x + dx * t - qx, ez = A.z + dz * t - qz;
            const r = ra + (rb - ra) * t;
            const d2 = ex * ex + ez * ez; if (d2 > r * r) return -Infinity;
            return A.y + (B.y - A.y) * t + Math.sqrt(r * r - d2);
          },
        });
      }
      // side branch
      if (len > 40 && rng() < 0.7) {
        const k = Math.floor(n * R(0.3, 0.7));
        const P = pts[k];
        const sub = []; const srs = [];
        let sa = yaw + (rng() < 0.5 ? 0.8 : -0.8), sx = P.x, sz = P.z;
        for (let i = 0; i <= 4; i++) { sub.push(V(sx, Math.max(baseHeight(sx, sz) + rs[k] * 0.4, P.y + i * 0.6), sz)); srs.push(rs[k] * 0.5 * (1 - i / 6)); sx += Math.cos(sa) * len * 0.08; sz += Math.sin(sa) * len * 0.08; sa += 0.1; }
        geos.push(tubeSimple(sub, srs, 6));
      }
    };
    // near oak: many
    for (let i = 0; i < 70; i++) { const a = R(0, 6.28), d = R(80, 700); add(OAK.x + Math.cos(a) * d, OAK.z + Math.sin(a) * d, R(15, 120), R(0.4, 2.6), R(0, 6.28)); }
    for (let i = 0; i < 50; i++) { const a = R(0, 6.28), d = R(40, 1500); add(SPAWN.x + Math.cos(a) * d, SPAWN.z + Math.sin(a) * d, R(10, 80), R(0.3, 1.6), R(0, 6.28)); }
    add(SPAWN.x + 25, SPAWN.z - 30, 95, 2.2, 0.4);   // hero twig near spawn
    const merged = mergeGeometries(geos);
    const m = new THREE.Mesh(merged, bark); m.castShadow = true; m.receiveShadow = true; scene.add(m);
  }

  _plants(scene) {
    // clover patches
    const cmat = vcolMat({ key: 'clover', trans: 0.8, rough: 0.5, side: THREE.DoubleSide, vertex: plantVertexSway });
    const cg = cloverGeometry(1);
    const citems = [];
    for (let i = 0; i < 9000 && citems.length < 5200; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.6) * 1500;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      const patch = N.n2(x * 0.008 + 3, z * 0.008);
      if (patch < 0.25 || grassDensity(x, z) < 0.05) continue;
      const h = R(3, 9);
      // scale: y stretch for stem height, leaf size stays ~1.6cm (approx by uniform+stretch)
      citems.push({ p: V(x, baseHeight(x, z), z), q: qY(R(0, 6.28), R(-0.15, 0.15), R(-0.15, 0.15)), s: V(R(0.9, 1.3), h, R(0.9, 1.3)) });
    }
    // stretch stem only: we bake height via non-uniform scale; leaflets get flattened, so use separate leaf geometry offset
    scatter(scene, cloverGeometryUnit(), cmat, citems, 400, true);

    // dandelions (rosette + stalk + head), stalks climbable
    const dmat = vcolMat({ key: 'dand', trans: 0.6, rough: 0.55, side: THREE.DoubleSide, vertex: plantVertexSway });
    const fmat = vcolMat({ key: 'flower', trans: 0.9, tint: 'vec3(1.2,1.0,0.3)', rough: 0.7, side: THREE.DoubleSide });
    const rosette = mergeGeometries(Array.from({ length: 9 }, (_, k) => { const l = dandelionLeaf(R(12, 22)); l.rotateY(k / 9 * Math.PI * 2 + rng() * 0.3); return strip(l); }));
    const headF = flowerHead(false), headC = flowerHead(true);
    const ritems = [], fitems = [], clitems = [];
    const stalkGeos = [];
    const aphidItems = [];
    const dspots = [];
    for (let i = 0; i < 2000 && dspots.length < 170; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.8) * 1300;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      if (Math.hypot(x - POND.x, z - POND.z) < POND.r * 1.1) continue;
      dspots.push([x, z]);
    }
    dspots.unshift([SPAWN.x + 14, SPAWN.z + 22]);   // one right by spawn
    dspots.forEach(([x, z], idx) => {
      const y = baseHeight(x, z);
      ritems.push({ p: V(x, y + 0.1, z), q: qY(R(0, 6.28)), s: S(R(0.8, 1.2)) });
      const h = idx === 0 ? 34 : R(18, 40);
      const lean = V(R(-0.12, 0.12), 1, R(-0.12, 0.12)).normalize();
      const pts = [];
      for (let k = 0; k <= 8; k++) { const t = k / 8; pts.push(V(x + lean.x * h * t + Math.sin(t * 2) * lean.x * 3, y + lean.y * h * t, z + lean.z * h * t + Math.sin(t * 2) * lean.z * 3)); }
      const rs = pts.map((_, k) => 0.28 - k * 0.008);
      const sg = tubeSimple(pts, rs, 6);
      colorize(sg, (v, c) => c.setRGB(0.22, 0.3, 0.12));
      stalkGeos.push(strip(sg));
      const top = pts[pts.length - 1];
      const clock = idx !== 0 && rng() < 0.3;
      const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), lean);
      (clock ? clitems : fitems).push({ p: top.clone(), q, s: S(R(0.9, 1.15)) });
      const st = { pts, r: 0.3, top, kind: 'dandelion', clock };
      stalks.push(st);
      if (!clock) foods.push({ p: top.clone().add(V(0, 0.8, 0)), kind: 'pollen', value: 22, alive: true, respawn: 0, radius: 2.5 });
      // aphid colony on some stalks
      if (rng() < 0.55 || idx === 0) {
        const n = 6 + Math.floor(rng() * 14);
        for (let k = 0; k < n; k++) {
          const t = R(0.15, 0.6);
          const pi = t * 8, i0 = Math.floor(pi);
          const P = pts[i0].clone().lerp(pts[Math.min(8, i0 + 1)], pi - i0);
          const ang = R(0, 6.28);
          const off = V(Math.cos(ang), 0, Math.sin(ang)).multiplyScalar(0.36);
          const ap = P.add(off);
          const it = { p: ap, q: new THREE.Quaternion().setFromEuler(new THREE.Euler(R(-0.3, 0.3), -ang + Math.PI / 2, Math.PI / 2 * 0.9)), s: V(0.11, 0.08, 0.17).multiplyScalar(R(0.8, 1.3)) };
          aphidItems.push(it);
          foods.push({ p: ap, kind: 'aphid', value: 9, alive: true, respawn: 0, item: it, radius: 0.9 });
        }
      }
    });
    scatter(scene, rosette, dmat, ritems, 500, true);
    scatter(scene, headF, fmat, fitems, 600, true);
    scatter(scene, headC, fmat, clitems, 600, false);
    const sm = new THREE.Mesh(mergeGeometries(stalkGeos), vcolMat({ key: 'stalk', trans: 0.6, rough: 0.5 })); sm.castShadow = true; sm.receiveShadow = true; scene.add(sm);
    // aphids
    const ag = new THREE.SphereGeometry(1, 10, 8);
    const am = patchMaterial(new THREE.MeshPhysicalMaterial({ color: 0x6fae2a, roughness: 0.25, clearcoat: 0.6, sheen: 0.4 }), { key: 'aphid', translucency: 0.9 });
    this.aphidMeshes = scatter(scene, ag, am, aphidItems, 400, false);
    // grass seed heads scattered on soil (food)
    const sg = new THREE.SphereGeometry(1, 8, 6);
    const seedMat = patchMaterial(new THREE.MeshStandardMaterial({ color: 0x9a7a45, roughness: 0.6 }), { key: 'seed' });
    const seedItems = [];
    for (let i = 0; i < 900; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.7) * 1200;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      const it = { p: V(x, baseHeight(x, z) + 0.12, z), q: qY(R(0, 6.28), 0, 1.4), s: V(0.12, 0.38, 0.12) };
      seedItems.push(it);
      foods.push({ p: it.p, kind: 'seed', value: 5, alive: true, respawn: 0, item: it, radius: 0.8 });
    }
    scatter(scene, sg, seedMat, seedItems, 400, false);
    // ferns near the oak
    const fernMat = vcolMat({ key: 'fern', trans: 0.85, rough: 0.5, side: THREE.DoubleSide, vertex: plantVertexSway });
    const fern = fernGeometry();
    const fitems2 = [];
    for (let i = 0; i < 60; i++) { const a = R(0, 6.28), d = R(150, 650); const x = OAK.x + Math.cos(a) * d, z = OAK.z + Math.sin(a) * d; fitems2.push({ p: V(x, baseHeight(x, z), z), q: qY(R(0, 6.28)), s: S(R(0.7, 1.4)) }); }
    scatter(scene, fern, fernMat, fitems2, 600, true);
  }

  _litter(scene) {
    // fallen curled leaves
    const g = new THREE.PlaneGeometry(1, 1.35, 8, 10);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, x * x * 0.9 + Math.sin((y + 0.7) * 2.2) * 0.12); }
    g.rotateX(-Math.PI / 2); g.translate(0, 0.02, 0);
    g.computeVertexNormals();
    const lm = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.75 });
    patchMaterial(lm, {
      key: 'litter', translucency: 0.5, transTint: 'vec3(1.3,0.9,0.4)',
      vertex: { head: `varying vec2 vLu; varying float vSeed;`, position: `#include <begin_vertex>\n vLu = uv; vSeed = fract(instanceMatrix[3].x*0.137 + instanceMatrix[3].z*0.071);` },
      frag: {
        head: `varying vec2 vLu; varying float vSeed;`,
        color: `
          vec2 q = vLu*2.0-1.0; float yy = vLu.y;
          float lobes = 0.5 + 0.13*sin(yy*22.0 + vSeed*6.0);
          float wdt = sin(yy*3.14159) * lobes * (1.1 - 0.35*yy);
          if(abs(q.x) > wdt) discard;
          float rot = smoothstep(0.55, 0.85, vnoise(vLu*7.0 + vSeed*31.0));
          vec3 a = vec3(0.42,0.2,0.05), b = vec3(0.6,0.4,0.1), c = vec3(0.22,0.12,0.05);
          vec3 lc = mix(a, b, vSeed);
          lc = mix(lc, c, rot*0.8);
          float vein = 1.0 - smoothstep(0.0, 0.03, abs(q.x));
          float sv = 1.0 - smoothstep(0.0, 0.025, abs(fract(yy*8.0 - abs(q.x)*2.0)-0.5)*0.25);
          lc *= 0.85 + 0.35*vein + 0.15*sv;
          diffuseColor.rgb = lc;
          float gB = vein*0.3 + sv*0.1 - rot*0.1;
        `,
        normal: bumpNormalGLSL('gB', 1.0),
      },
    });
    const items = [];
    for (let i = 0; i < 1800; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.55) * 900;
      const x = OAK.x + Math.cos(a) * d, z = OAK.z + Math.sin(a) * d;
      const sc = R(7, 13);
      items.push({ p: V(x, baseHeight(x, z) + R(0, 0.6), z), q: qY(R(0, 6.28), R(-0.25, 0.25), R(-0.25, 0.25)), s: V(sc, sc * R(0.8, 1.5), sc) });
    }
    for (let i = 0; i < 300; i++) {
      const a = R(0, 6.28), d = R(0, 1600);
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      const sc = R(6, 12);
      items.push({ p: V(x, baseHeight(x, z) + R(0, 0.4), z), q: qY(R(0, 6.28), R(-0.2, 0.2), R(-0.2, 0.2)), s: V(sc, sc, sc) });
    }
    scatter(scene, g, lm, items, 400, true);
    // acorns
    const nut = new THREE.SphereGeometry(1, 16, 12); nut.scale(0.75, 1.1, 0.75);
    colorize(nut, (v, c) => { const t = v.y; c.setRGB(0.42 + t * 0.08, 0.3 + t * 0.03, 0.12); });
    const cap = new THREE.SphereGeometry(0.85, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2); cap.translate(0, 0.45, 0);
    colorize(cap, (v, c) => c.setRGB(0.3, 0.24, 0.14));
    const acorn = mergeGeometries([strip(nut), strip(cap)]);
    acorn.rotateZ(Math.PI / 2);
    const am = vcolMat({ key: 'acorn', rough: 0.4, frag: { color: `diffuseColor.rgb *= 0.8 + 0.4*vnoise3(vWorldPos*8.0);` } });
    const aitems = [];
    for (let i = 0; i < 90; i++) {
      const a = R(0, 6.28), d = R(60, 650);
      const x = OAK.x + Math.cos(a) * d, z = OAK.z + Math.sin(a) * d;
      const sc = R(0.9, 1.2) * 1.0;
      const y = baseHeight(x, z) + 0.7 * sc;
      aitems.push({ p: V(x, y, z), q: qY(R(0, 6.28)), s: S(sc) });
      addCollider({ x, z, r: 1.4 * sc, kind: 'acorn', height(px, pz) { const d2 = ((px - x) ** 2 + (pz - z) ** 2) / (1.1 * sc) ** 2; return d2 >= 1 ? -Infinity : y + 0.75 * sc * Math.sqrt(1 - d2); } });
    }
    scatter(scene, acorn, am, aitems, 600, true);
  }

  _rubbish(scene) {
    // ---- drink can lying on its side (generic design, no brand) ----
    const canR = 3.3, canL = 11.5;
    const cg = new THREE.CylinderGeometry(canR, canR, canL, 48, 24, false);
    const p = cg.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const rr = Math.hypot(v.x, v.z);
      if (rr > 0.1) {
        const dent = 1 - 0.07 * Math.max(0, N.n2(v.y * 0.4, Math.atan2(v.z, v.x) * 1.5) - 0.2) - 0.03 * N.n2(v.y, Math.atan2(v.z, v.x) * 3);
        const neck = Math.abs(v.y) > canL / 2 - 0.8 ? 1 - (Math.abs(v.y) - (canL / 2 - 0.8)) * 0.12 : 1;
        v.x *= dent * neck; v.z *= dent * neck;
      }
      p.setXYZ(i, v.x, v.y, v.z);
    }
    cg.computeVertexNormals();
    const canMat = patchMaterial(new THREE.MeshStandardMaterial({ metalness: 1, roughness: 0.28 }), {
      key: 'can',
      vertex: { head: 'varying vec3 vObj;', position: '#include <begin_vertex>\n vObj = position;' },
      frag: {
        head: 'varying vec3 vObj;',
        color: `
          float ang = atan(vObj.z, vObj.x);
          float yy = vObj.y;
          float body = step(abs(yy), 4.9);
          float wave = sin(ang*2.0 + yy*0.35)*1.2;
          vec3 red = vec3(0.55,0.02,0.03), white = vec3(0.9,0.9,0.92), silver = vec3(0.75,0.76,0.78);
          vec3 c = mix(silver, red, body);
          c = mix(c, white, body*smoothstep(0.25,0.0,abs(yy - wave))*1.0);
          c = mix(c, silver*0.9, body*step(0.0, sin(ang*40.0))*smoothstep(0.1, 0.0, abs(abs(yy)-4.6)));
          float dirt = smoothstep(0.55, 0.85, fbm(vObj.xy*0.6 + vObj.z*0.3));
          c = mix(c, vec3(0.12,0.09,0.06), dirt*0.7);
          diffuseColor.rgb = c;
          float gMetal = mix(1.0, 0.0, dirt) * mix(0.75, 1.0, body);
        `,
        rough: `roughnessFactor = mix(0.22, 0.9, 1.0 - gMetal);`,
      },
    });
    canMat.onBeforeCompile = ((orig) => (sh) => { orig(sh); sh.fragmentShader = sh.fragmentShader.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n metalnessFactor = gMetal;'); })(canMat.onBeforeCompile);
    const can = new THREE.Mesh(cg, canMat);
    const cx = SPAWN.x + 150, cz = SPAWN.z + 60, cyaw = 0.7;
    const cy = baseHeight(cx, cz) + canR - 0.6;
    can.position.set(cx, cy, cz); can.rotation.set(0, cyaw, Math.PI / 2);
    can.castShadow = can.receiveShadow = true; scene.add(can);
    {
      const ax = Math.cos(-cyaw), az = Math.sin(-cyaw); // axis direction after rotations (local y -> world x rotated by yaw)
      addCollider({ x: cx, z: cz, r: canL / 2 + canR, kind: 'can', noGrass: true, footR: canL / 2, height(px, pz) {
        const dx = px - cx, dz = pz - cz;
        const along = dx * ax + dz * az; if (Math.abs(along) > canL / 2) return -Infinity;
        const perp = -dx * az + dz * ax; if (Math.abs(perp) >= canR) return -Infinity;
        return cy + Math.sqrt(canR * canR - perp * perp);
      } });
    }
    // ---- bottle cap upside down holding a dew pool ----
    const capG = new THREE.CylinderGeometry(1.3, 1.3, 0.6, 42, 3, true);
    const cp = capG.attributes.position;
    for (let i = 0; i < cp.count; i++) { v.fromBufferAttribute(cp, i); const a = Math.atan2(v.z, v.x); const k = 1 + 0.045 * Math.sin(a * 21) * (v.y < 0 ? 1 : 0.3); cp.setXYZ(i, v.x * k, v.y, v.z * k); }
    capG.computeVertexNormals();
    const capBottom = new THREE.CircleGeometry(1.3, 42); capBottom.rotateX(-Math.PI / 2); capBottom.translate(0, -0.29, 0);
    const capMesh = new THREE.Mesh(mergeGeometries([capG, capBottom].map(g => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; })), new THREE.MeshStandardMaterial({ color: 0x0b3a8a, metalness: 0.85, roughness: 0.35, side: THREE.DoubleSide }));
    patchMaterial(capMesh.material, { key: 'cap' });
    const bx = SPAWN.x - 40, bz = SPAWN.z - 45, by = baseHeight(bx, bz) + 0.25;
    capMesh.position.set(bx, by, bz); capMesh.castShadow = capMesh.receiveShadow = true; scene.add(capMesh);
    addCollider({ x: bx, z: bz, r: 1.5, kind: 'cap', noGrass: true, footR: 1.4, height(px, pz) { const d = Math.hypot(px - bx, pz - bz); return d > 1.35 ? -Infinity : (d > 1.15 ? by + 0.3 : by + 0.1); } });
    const pool = new THREE.Mesh(new THREE.CircleGeometry(1.2, 32), patchMaterial(new THREE.MeshPhysicalMaterial({ color: 0x223040, roughness: 0.02, metalness: 0, transparent: true, opacity: 0.55, clearcoat: 1 }), { key: 'pool' }));
    pool.rotation.x = -Math.PI / 2; pool.position.set(bx, by + 0.12, bz); scene.add(pool);
    // ---- cigarette butt ----
    const buttG = new THREE.CylinderGeometry(0.4, 0.4, 2.6, 24, 8);
    const buttM = patchMaterial(new THREE.MeshStandardMaterial({ roughness: 0.8 }), {
      key: 'butt', vertex: { head: 'varying vec3 vObj;', position: '#include <begin_vertex>\n vObj = position;' },
      frag: { head: 'varying vec3 vObj;', color: `
        float f = step(vObj.y, 0.3);
        vec3 c = mix(vec3(0.85,0.83,0.78), vec3(0.75,0.45,0.18)*(0.8+0.4*step(0.6, vnoise(vObj.xz*30.0+vObj.y*20.0))), f);
        c = mix(c, vec3(0.08,0.06,0.05), smoothstep(1.0, 1.3, vObj.y));
        c *= 0.75 + 0.25*vnoise(vObj.xy*8.0);
        diffuseColor.rgb = c;` },
    });
    const butt = new THREE.Mesh(buttG, buttM);
    const ux = SPAWN.x + 70, uz = SPAWN.z - 110, uy = baseHeight(ux, uz) + 0.35;
    butt.position.set(ux, uy, uz); butt.rotation.set(0, 1.9, Math.PI / 2); butt.castShadow = butt.receiveShadow = true; scene.add(butt);
    // ---- crisp packet (crinkled foil, generic) ----
    const pg = new THREE.PlaneGeometry(15, 20, 40, 50);
    const pp = pg.attributes.position;
    for (let i = 0; i < pp.count; i++) {
      const x = pp.getX(i), y = pp.getY(i);
      const z = N.n2(x * 0.5, y * 0.5) * 0.35 + Math.abs(N.n2(x * 1.6, y * 1.6)) * 0.25 + Math.sin(x * 0.4) * 0.6 + 1.0 * Math.exp(-(x * x + y * y) / 40);
      pp.setZ(i, z);
    }
    pg.rotateX(-Math.PI / 2); pg.computeVertexNormals();
    const pm = patchMaterial(new THREE.MeshStandardMaterial({ metalness: 0.9, roughness: 0.25, side: THREE.DoubleSide }), {
      key: 'packet', vertex: { head: 'varying vec2 vU;', position: '#include <begin_vertex>\n vU = uv;' },
      frag: { head: 'varying vec2 vU;', color: `
        vec3 c = gl_FrontFacing ? mix(vec3(0.05,0.25,0.12), vec3(0.95,0.75,0.1), step(0.62, vU.y)*step(vU.y,0.78)) : vec3(0.8,0.8,0.82);
        c = mix(c, vec3(0.9), step(0.97, vU.y));
        diffuseColor.rgb = c;` },
    });
    const pk = new THREE.Mesh(pg, pm);
    const kx = SPAWN.x - 260, kz = SPAWN.z - 150; const ky = baseHeight(kx, kz) + 0.3;
    pk.position.set(kx, ky, kz); pk.rotation.y = 0.5; pk.castShadow = pk.receiveShadow = true; scene.add(pk);
  }

  _mushrooms(scene) {
    const capPts = [];
    for (let i = 0; i <= 14; i++) { const t = i / 14; capPts.push(new THREE.Vector2(Math.sin(t * Math.PI / 2) * 1.0 + 0.001, Math.cos(t * Math.PI / 2) * 0.55)); }
    capPts.push(new THREE.Vector2(0.92, -0.05), new THREE.Vector2(0.15, -0.1));
    const capG = new THREE.LatheGeometry(capPts, 32);
    colorize(capG, (v, c) => v.y < 0 ? c.setRGB(0.75, 0.68, 0.58) : c.setRGB(0.55 + v.y * 0.3, 0.32 + v.y * 0.2, 0.16));
    const stemG = new THREE.CylinderGeometry(0.12, 0.17, 1, 14, 4); stemG.translate(0, -0.5, 0);
    colorize(stemG, (v, c) => c.setRGB(0.82, 0.78, 0.7));
    const mm = vcolMat({ key: 'mush', rough: 0.55, trans: 0.3, tint: 'vec3(1.0,0.8,0.5)', frag: { color: `diffuseColor.rgb *= 0.85 + 0.3*vnoise3(vWorldPos*2.0);` } });
    const cluster = (x, z, n) => {
      for (let i = 0; i < n; i++) {
        const mx = x + R(-8, 8), mz = z + R(-8, 8);
        const capR = R(2.5, 6), stemH = R(4, 9);
        const gy = baseHeight(mx, mz);
        const grp = new THREE.Group();
        const st = new THREE.Mesh(stemG, mm); st.scale.set(capR, stemH, capR); st.position.y = stemH;
        const cp = new THREE.Mesh(capG, mm); cp.scale.set(capR, capR, capR); cp.position.y = stemH;
        grp.add(st, cp); grp.position.set(mx, gy, mz); grp.rotation.set(R(-0.1, 0.1), R(0, 6), R(-0.1, 0.1));
        grp.traverse(o => { o.castShadow = o.receiveShadow = true; });
        scene.add(grp);
        const topY = gy + stemH;
        addCollider({ x: mx, z: mz, r: capR * 1.02, kind: 'mushroom', height(px, pz) { const d = Math.hypot(px - mx, pz - mz) / capR; return d >= 1 ? -Infinity : topY + 0.55 * capR * Math.cos(Math.min(d, 1) * Math.PI / 2); } });
        stalks.push({ pts: [V(mx, gy, mz), V(mx, topY - 0.3, mz)], r: capR * 0.15, top: V(mx, topY + 0.55 * capR, mz), kind: 'mushroom' });
        foods.push({ p: V(mx, topY + 0.5 * capR, mz), kind: 'fungus', value: 14, alive: true, respawn: 0, radius: capR * 0.8 });
      }
    };
    cluster(OAK.x + 140, OAK.z - 90, 7);
    cluster(OAK.x - 120, OAK.z + 160, 5);
    cluster(SPAWN.x - 150, SPAWN.z + 160, 4);
  }

  _water(scene) {
    const size = POND.r * 2.8;
    const geo = new THREE.CircleGeometry(size / 2, 96);
    const shader = {
      uniforms: {
        color: { value: new THREE.Color(0x7f9aa6) }, tDiffuse: { value: null }, textureMatrix: { value: null },
        uTime: U.uTime, uSunDirW: U.uSunDirW, uSunColor: { value: new THREE.Color(1, 0.9, 0.7) }, uCam: { value: new THREE.Vector3() },
      },
      vertexShader: /* glsl */`
        uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWP;
        #include <common>
        #include <logdepthbuf_pars_vertex>
        void main(){ vUv = textureMatrix * vec4(position,1.0); vec4 wp = modelMatrix*vec4(position,1.0); vWP = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 color; uniform sampler2D tDiffuse; uniform float uTime; uniform vec3 uSunDirW; uniform vec3 uSunColor; uniform vec3 uCam;
        varying vec4 vUv; varying vec3 vWP;
        #include <logdepthbuf_pars_fragment>
        vec2 wv(vec2 p, float t){
          vec2 g = vec2(0.0);
          g += vec2(cos(p.x*0.21 + t*1.1), sin(p.y*0.17 + t*0.9))*0.25;
          g += vec2(sin(p.x*0.63 - p.y*0.4 + t*2.1), cos(p.y*0.71 + p.x*0.3 - t*1.8))*0.12;
          g += vec2(sin(p.x*1.9 + p.y*1.3 + t*3.7), cos(p.y*2.3 - p.x*0.7 + t*3.1))*0.05;
          return g;
        }
        void main(){
          #include <logdepthbuf_fragment>
          vec2 g = wv(vWP.xz, uTime);
          vec3 n = normalize(vec3(-g.x*0.25, 1.0, -g.y*0.25));
          vec3 V = normalize(uCam - vWP);
          float fres = 0.02 + 0.98*pow(1.0 - max(dot(n, V), 0.0), 5.0);
          vec4 uv = vUv; uv.xy += n.xz * 2.0;
          vec3 refl = texture2DProj(tDiffuse, uv).rgb;
          vec3 deep = vec3(0.012, 0.028, 0.024);
          vec3 col = mix(deep, refl, fres);
          vec3 H = normalize(V + uSunDirW);
          col += uSunColor * pow(max(dot(n, H), 0.0), 900.0) * 60.0;
          gl_FragColor = vec4(col, 1.0);
        }`,
    };
    const water = new Reflector(geo, { textureWidth: 768, textureHeight: 768, clipBias: 0.003, shader, multisample: 0 });
    water.rotation.x = -Math.PI / 2;
    water.position.set(POND.x, POND.y, POND.z);
    scene.add(water);
    this.water = water;
    // duckweed / floating specks
    const dg = new THREE.CircleGeometry(0.35, 7); dg.rotateX(-Math.PI / 2);
    const dm = patchMaterial(new THREE.MeshStandardMaterial({ color: 0x4f8a1a, roughness: 0.5 }), { key: 'duck', translucency: 0.6 });
    const items = [];
    for (let i = 0; i < 1400; i++) {
      const a = R(0, 6.28), d = Math.sqrt(rng()) * POND.r * 0.9;
      const x = POND.x + Math.cos(a) * d, z = POND.z + Math.sin(a) * d;
      if (baseHeight(x, z) > POND.y - 0.2) continue;
      if (N.n2(x * 0.03, z * 0.03) < 0.15) continue;
      items.push({ p: V(x, POND.y + 0.03, z), q: qY(R(0, 6)), s: S(R(0.6, 1.5)) });
    }
    scatter(scene, dg, dm, items, 400, false);
  }

  _web(scene) {
    // orb web strung between hero boulder edge and a tall grass clump near spawn
    const c = V(SPAWN.x - 25, baseHeight(SPAWN.x - 25, SPAWN.z + 50) + 14, SPAWN.z + 50);
    const pts = [];
    const nR = 26, rad = 12;
    const ux = V(Math.cos(0.3), 0, Math.sin(0.3)), uy = V(0, 1, 0);
    const P = (a, r) => c.clone().addScaledVector(ux, Math.cos(a) * r).addScaledVector(uy, Math.sin(a) * r * 0.9);
    for (let i = 0; i < nR; i++) { const a = i / nR * Math.PI * 2; pts.push(c.clone(), P(a, rad * (0.9 + 0.2 * rng()))); }
    let prev = null;
    for (let s = 0; s < 34 * nR; s++) {
      const a = s / nR * Math.PI * 2; const r = 1.2 + s / (34 * nR) * (rad - 1.5);
      const q = P(a, r); if (prev) pts.push(prev, q); prev = q;
    }
    // anchor lines
    pts.push(P(0.4, rad), P(0.4, rad).add(V(4, 9, 2)), P(3.6, rad), P(3.6, rad).add(V(-6, -14, 0)), P(1.9, rad), P(1.9, rad).add(V(1, 10, -3)));
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const m = new THREE.ShaderMaterial({
      uniforms: { uSunDirW: U.uSunDirW, uTime: U.uTime },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vWP; void main(){ vec4 w = modelMatrix*vec4(position,1.0); vWP = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `uniform vec3 uSunDirW; varying vec3 vWP;
        void main(){ vec3 V = normalize(cameraPosition - vWP); float b = pow(max(dot(-V, uSunDirW),0.0), 4.0);
          vec3 irid = 0.5+0.5*cos(6.28*(vec3(0.0,0.33,0.67) + length(vWP)*0.3));
          gl_FragColor = vec4((vec3(0.18) + irid*b*3.0)*0.6, 1.0); }`,
    });
    scene.add(new THREE.LineSegments(g, m));
    // dew beads on the web
    const bead = new THREE.SphereGeometry(1, 10, 8);
    const items = [];
    for (let i = 0; i < 220; i++) { const k = Math.floor(rng() * pts.length / 2) * 2; const q = pts[k].clone().lerp(pts[k + 1], rng()); items.push({ p: q, q: new THREE.Quaternion(), s: S(R(0.03, 0.09)) }); }
    scatter(scene, bead, dewMaterial(), items, 1000, false);
  }

  _anthill(scene) {
    // crumb mound texture
    const g = new THREE.IcosahedronGeometry(1, 1);
    const items = [];
    for (let i = 0; i < 2600; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.6) * 46;
      const x = ANTHILL.x + Math.cos(a) * d, z = ANTHILL.z + Math.sin(a) * d;
      if (d < 3.2) continue;
      items.push({ p: V(x, baseHeight(x, z) + 0.05, z), q: qY(R(0, 6), R(0, 3), R(0, 3)), s: S(R(0.12, 0.45)) });
    }
    const m = patchMaterial(new THREE.MeshStandardMaterial({ color: 0x2a1c12, roughness: 0.95 }), { key: 'crumb', frag: { color: 'diffuseColor.rgb *= 0.7 + 0.6*vnoise3(vWorldPos*3.0);' } });
    scatter(scene, g, m, items, 200, false);
    const hole = new THREE.Mesh(new THREE.CircleGeometry(2.6, 24), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    hole.rotation.x = -Math.PI / 2; hole.position.set(ANTHILL.x, baseHeight(ANTHILL.x, ANTHILL.z) + 0.15, ANTHILL.z);
    scene.add(hole);
  }

  update(dt, camera, renderer) {
    if (this.water) {
      const wu = this.water.material.uniforms;
      wu.uCam.value.copy(camera.position); wu.uTime.value = U.uTime.value; wu.uSunDirW.value.copy(U.uSunDirW.value);
      if (this.sunColor) wu.uSunColor.value.copy(this.sunColor);
      const d = Math.hypot(camera.position.x - POND.x, camera.position.z - POND.z);
      this.water.visible = d < POND.r + 900;
    }
  }
  eatFood(f) {
    f.alive = false; f.respawn = 90 + Math.random() * 90;
    if (f.item) { const m4 = new THREE.Matrix4().makeScale(0, 0, 0); f.item.mesh.setMatrixAt(f.item.index, m4); f.item.mesh.instanceMatrix.needsUpdate = true; }
  }
  tickFood(dt) {
    const m4 = new THREE.Matrix4();
    for (const f of foods) {
      if (f.alive) continue;
      f.respawn -= dt;
      if (f.respawn <= 0) { f.alive = true; if (f.item) { m4.compose(f.item.p, f.item.q, f.item.s); f.item.mesh.setMatrixAt(f.item.index, m4); f.item.mesh.instanceMatrix.needsUpdate = true; } }
    }
  }
}

export function dewMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0x0a0d10, roughness: 0.02, metalness: 0.0, envMapIntensity: 3.0 });
  return patchMaterial(m, {
    key: 'dew',
    frag: {
      color: ``,
    },
    onShader(sh) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
        { vec3 Vv = normalize(vViewPosition); float rim = pow(1.0 - abs(dot(normal, Vv)), 2.0);
          outgoingLight += vec3(0.25,0.32,0.2)*0.4*(1.0-rim) + rim*vec3(0.5,0.6,0.7)*0.6; }
        #include <opaque_fragment>`);
    },
  });
}

function tubeSimple(points, radii, radial) {
  const pos = [], nor = [], idx = [];
  const t = new THREE.Vector3(), n = new THREE.Vector3(), b = new THREE.Vector3(), v = new THREE.Vector3();
  let prev = null;
  for (let i = 0; i < points.length; i++) {
    if (i < points.length - 1) t.subVectors(points[i + 1], points[i]).normalize(); else t.subVectors(points[i], points[i - 1]).normalize();
    if (!prev) n.crossVectors(t, Math.abs(t.y) > 0.9 ? V(1, 0, 0) : V(0, 1, 0)).normalize();
    else n.copy(prev).addScaledVector(t, -prev.dot(t)).normalize();
    prev = n.clone();
    b.crossVectors(t, n);
    for (let r = 0; r <= radial; r++) {
      const a = r / radial * Math.PI * 2;
      v.set(0, 0, 0).addScaledVector(n, Math.cos(a)).addScaledVector(b, Math.sin(a));
      pos.push(points[i].x + v.x * radii[i], points[i].y + v.y * radii[i], points[i].z + v.z * radii[i]);
      nor.push(v.x, v.y, v.z);
    }
  }
  for (let i = 0; i < points.length - 1; i++) for (let r = 0; r < radial; r++) { const a = i * (radial + 1) + r, c = a + radial + 1; idx.push(a, c, a + 1, a + 1, c, c + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
  const by = new Float32Array(pos.length / 3).fill(points[0].y);
  g.setAttribute('aBaseY', new THREE.BufferAttribute(by, 1));
  g.setIndex(idx);
  return g;
}

// clover with stem height normalised to 1 (instances scale y); leaflets are attached at y=1 and
// counter-scaled in the vertex shader is overkill — we keep leaflets small and accept slight stretch.
function cloverGeometryUnit() {
  const parts = [];
  const stem = new THREE.CylinderGeometry(0.06, 0.08, 1, 5, 4); stem.translate(0, 0.5, 0);
  colorize(stem, (v, c) => c.setRGB(0.15, 0.25, 0.08));
  parts.push(strip(stem));
  for (let k = 0; k < 3; k++) {
    const l = heartLeaflet(1.6, 1.4);
    l.scale(1, 0.08, 1);    // leaflets thin in y so stem-stretch keeps them flat-ish
    l.rotateY(k * Math.PI * 2 / 3);
    l.translate(0, 1, 0);
    parts.push(strip(l));
  }
  return mergeGeometries(parts);
}

function fernGeometry() {
  const parts = [];
  for (let f = 0; f < 7; f++) {
    const yaw = f / 7 * Math.PI * 2;
    const len = 45 + f * 3;
    const spine = [];
    for (let i = 0; i <= 12; i++) { const t = i / 12; spine.push(V(Math.cos(yaw) * t * len * 0.8, Math.sin(t * 2.2) * len * 0.45, Math.sin(yaw) * t * len * 0.8)); }
    const sg = tubeSimple(spine, spine.map((_, i) => 0.25 * (1 - i / 14)), 4); colorize(sg, (v, c) => c.setRGB(0.15, 0.22, 0.06)); parts.push(strip(sg));
    for (let i = 1; i < 12; i++) {
      const t = i / 12, pl = (1 - t) * 7 + 1.5;
      for (const side of [-1, 1]) {
        const g = new THREE.PlaneGeometry(1.4, pl, 1, 3); g.translate(0, pl / 2, 0);
        const pp = g.attributes.position; for (let k = 0; k < pp.count; k++) { const y = pp.getY(k); pp.setX(k, pp.getX(k) * (1 - y / pl * 0.7)); pp.setZ(k, -y * y * 0.02); }
        g.rotateX(-Math.PI / 2 + 0.2); g.rotateY(yaw + side * 1.3 + Math.PI / 2 * 0); g.rotateY(side > 0 ? -Math.PI / 2 : Math.PI / 2);
        g.translate(spine[i].x, spine[i].y, spine[i].z);
        g.computeVertexNormals();
        colorize(g, (v, c) => c.setRGB(0.09, 0.24, 0.04));
        parts.push(strip(g));
      }
    }
  }
  return mergeGeometries(parts);
}
