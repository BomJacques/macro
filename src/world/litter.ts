// @ts-nocheck
// Ground litter: fallen dry leaves (three leaf forms, curled and crinkled), twigs, and human rubbish
// (crown caps, ring pulls, cigarette butts, wrapper scraps, spent matches). All procedural; all walkable.
import * as THREE from 'three/webgpu';
import { attribute, uv, vec3, vec2, float, mix, smoothstep, abs, fract, step, positionLocal, positionWorld, frontFacing, select, sin, max, length } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { baseHeight, addCollider, colliders, grassDensity, supportNormal, POND, SPAWN, TRAIL, OAK } from './world';
import { n01, fbm01, bumpFromHeight } from './terrain';
import { mulberry32 } from '../core/noise';

const rng = mulberry32(31337);
const R = (a: number, b: number) => a + (b - a) * rng();
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), e = new THREE.Euler(), sc = V(), nrm = V(), UP = V(0, 1, 0);

/** Orient to the ground at (x,z), yaw, small random tilt; returns the ground height. */
function groundPose(x, z, yaw, tilt, lift = 0) {
  const y = baseHeight(x, z) + lift;
  supportNormal(x, z, nrm, 1.5);
  q.setFromUnitVectors(UP, nrm);
  q2.setFromEuler(e.set(R(-tilt, tilt), yaw, R(-tilt, tilt)));
  q.multiply(q2);
  return y;
}
const inPond = (x, z) => Math.hypot(x - POND.x, z - POND.z) < POND.r * 1.25;

// ------------------------------------------------------------------ leaves
/** Unit-length leaf along +z (petiole at z=-0.5), width along x, curled and crinkled. kind: 0 lobed, 1 oval, 2 rolled-dry. */
function leafGeometry(kind: number) {
  const T = 12, C = 6;
  const W = [0.33, 0.3, 0.28][kind], roll = [1.6, 2.4, 7.5][kind], arch = [0.05, 0.035, 0.07][kind];
  const pos = [], uvs = [], idx = [];
  for (let i = 0; i <= T; i++) {
    const t = i / T;                                                   // 0 petiole .. 1 tip
    const tl = Math.max(0, (t - 0.07) / 0.93);
    let w = Math.pow(Math.sin(Math.PI * Math.pow(tl, 0.85)), 0.75) * W;
    if (kind === 0) w *= 1 - 0.34 * (0.5 + 0.5 * Math.cos(tl * Math.PI * 2 * 4.5));   // rounded lobes
    if (t < 0.07) w = 0.012;                                            // petiole
    for (let j = 0; j <= C; j++) {
      const s = j / C * 2 - 1;
      const ang = s * w * roll;
      let x = roll > 0.01 ? Math.sin(ang) / roll : s * w;
      let y = roll > 0.01 ? (1 - Math.cos(ang)) / roll : 0;
      y += arch * (1 - (2 * t - 1) ** 2) + 0.012 * Math.sin(t * 31 + s * 7) + (kind === 2 ? 0.05 * Math.sin(t * 9) * s : 0);
      pos.push(x, y, t - 0.5); uvs.push(s * 0.5 + 0.5, t);
    }
  }
  for (let i = 0; i < T; i++) for (let j = 0; j < C; j++) { const a = i * (C + 1) + j, b = a + 1, c = a + C + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function leafMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.78, alphaTest: 0.5 });
  const L = attribute('aLeaf', 'vec3');                 // x palette, y decay, z seed
  const u = uv().x, v = uv().y, cu = abs(u.sub(0.5));
  const tan = vec3(0.46, 0.32, 0.16), russet = vec3(0.4, 0.17, 0.065), brown = vec3(0.17, 0.1, 0.055), ochre = vec3(0.6, 0.45, 0.14), grey = vec3(0.2, 0.17, 0.13);
  const p = L.x;
  let c: any = mix(ochre, tan, smoothstep(0.0, 0.25, p));
  c = mix(c, russet, smoothstep(0.3, 0.5, p));
  c = mix(c, brown, smoothstep(0.55, 0.75, p));
  c = mix(c, grey, smoothstep(0.85, 1.0, p));
  const mid = smoothstep(0.035, 0.0, cu).mul(step(0.05, v));
  const lat = smoothstep(0.1, 0.0, abs(fract(v.mul(8.0).sub(cu.mul(3.5)).add(L.z)).sub(0.5))).mul(0.6).mul(smoothstep(0.02, 0.08, cu));
  const blotch = fbm01(vec3(u.mul(5), v.mul(9), L.z.mul(10)), 3);
  c = c.mul(blotch.mul(0.45).add(0.75));
  c = mix(c, c.mul(1.35).add(0.03), mid.add(lat.mul(0.4)));
  c = mix(c, c.mul(0.55), smoothstep(0.28, 0.42, cu.div(max(sin(v.mul(3.14)), 0.2))).mul(0.6));     // darker crisp margins
  c = mix(c, c.mul(0.45), step(0.82, n01(vec3(u.mul(28), v.mul(40), L.z.mul(7)))).mul(L.y));       // fungal spots
  m.colorNode = c;
  // decay eats holes between the veins
  const hole = step(n01(vec3(u.mul(7), v.mul(11), L.z.mul(13))), L.y.mul(0.5).sub(0.1)).mul(float(1).sub(mid)).mul(float(1).sub(lat.mul(1.5)));
  m.opacityNode = float(1).sub(hole);
  m.normalNode = bumpFromHeight(mid.mul(0.015).add(lat.mul(0.006)).add(blotch.mul(0.01)), 1.0);
  return m;
}

// ------------------------------------------------------------------ rubbish
function crownCap() {
  const skirt = new THREE.CylinderGeometry(1.6, 1.72, 0.62, 84, 1, true);
  const p = skirt.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), a = Math.atan2(z, x), k = 1 + 0.055 * Math.cos(a * 21) * (p.getY(i) < 0 ? 1 : 0.2); p.setX(i, x * k); p.setZ(i, z * k); }
  const top = new THREE.CircleGeometry(1.6, 48); top.rotateX(-Math.PI / 2); top.translate(0, 0.31, 0);
  for (const g of [skirt, top]) { g.deleteAttribute('uv'); }
  const g = mergeGeometries([skirt.toNonIndexed(), top.toNonIndexed()]); g.computeVertexNormals(); g.translate(0, 0.31, 0);
  return g;
}
function ringPull() {
  const s = new THREE.Shape(); s.absellipse(0, 0, 1.25, 0.75, 0, Math.PI * 2);
  const h = new THREE.Path(); h.absellipse(0.15, 0, 0.75, 0.42, 0, Math.PI * 2, true); s.holes.push(h);
  const tab = new THREE.Shape(); tab.moveTo(-1.1, -0.45); tab.lineTo(-2.0, -0.4); tab.quadraticCurveTo(-2.4, 0, -2.0, 0.4); tab.lineTo(-1.1, 0.45);
  const g = mergeGeometries([new THREE.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: false, curveSegments: 24 }), new THREE.ExtrudeGeometry(tab, { depth: 0.07, bevelEnabled: false })].map(x => { x.deleteAttribute('uv'); return x; }));
  g.rotateX(-Math.PI / 2); return g;
}
function butt() {
  const f = new THREE.CylinderGeometry(0.38, 0.38, 2.1, 20, 1); f.rotateZ(Math.PI / 2); f.translate(-0.3, 0.38, 0);
  const pap = new THREE.CylinderGeometry(0.36, 0.33, 0.9, 20, 4); pap.rotateZ(Math.PI / 2); pap.translate(1.2, 0.36, 0);
  const pp = pap.attributes.position; for (let i = 0; i < pp.count; i++) { const x = pp.getX(i); pp.setY(i, pp.getY(i) + Math.sin(x * 9 + pp.getZ(i) * 7) * 0.03); }
  for (const g of [f, pap]) g.deleteAttribute('uv');
  // tag sections with a part id for the shader: 0 filter, 1 paper/ash
  const tag = (g, v) => { g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill(v), 1)); return g.toNonIndexed(); };
  const g = mergeGeometries([tag(f, 0), tag(pap, 1)]); g.computeVertexNormals(); return g;
}
function wrapper() {
  const g = new THREE.PlaneGeometry(4.5, 3.2, 18, 14); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setY(i, 0.25 + Math.abs(Math.sin(x * 2.1 + z * 0.7)) * 0.35 + Math.sin(z * 3.3 - x) * 0.18 + Math.max(0, x - 1.2) * 0.4); }
  g.computeVertexNormals(); return g;
}
function match() {
  const s = new THREE.BoxGeometry(4.4, 0.22, 0.22); s.translate(0, 0.11, 0);
  const h = new THREE.SphereGeometry(0.2, 10, 8); h.scale(1.5, 1, 1); h.translate(2.25, 0.16, 0);
  for (const g of [s, h]) g.deleteAttribute('uv');
  const g = mergeGeometries([s.toNonIndexed(), h.toNonIndexed()]); g.computeVertexNormals(); return g;
}

function twigMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  const wp = positionWorld;
  const ridge = n01(wp.mul(vec3(4, 11, 4))).mul(0.6).add(n01(wp.mul(16)).mul(0.4));   // fissured, flaking bark
  const lich = smoothstep(0.66, 0.78, fbm01(wp.mul(0.45), 3));
  m.colorNode = mix(vec3(0.24, 0.17, 0.1).mul(ridge.mul(0.8).add(0.5)), vec3(0.42, 0.46, 0.3), lich.mul(0.7));
  m.normalNode = bumpFromHeight(ridge.mul(0.12).add(lich.mul(0.04)), 1.0);
  m.roughness = 0.95;
  return m;
}

const MAT = {
  cap: () => {
    const m = new THREE.MeshPhysicalNodeMaterial({ metalness: 0.7, roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.25 });
    const paint = attribute('color', 'vec3');
    const rust = smoothstep(0.62, 0.8, fbm01(positionWorld.mul(1.4), 3));
    const scratch = step(0.93, n01(positionLocal.mul(vec3(30, 2, 30))));
    m.colorNode = mix(mix(paint, vec3(0.7, 0.68, 0.62), scratch), vec3(0.32, 0.14, 0.05), rust);
    m.roughnessNode = mix(0.3, 0.9, rust); m.metalnessNode = mix(0.7, 0.2, rust);
    return m;
  },
  alu: () => new THREE.MeshPhysicalNodeMaterial({ color: 0xbfc2c4, metalness: 1, roughness: 0.28 }),
  butt: () => {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
    const part = attribute('aPart', 'float'), lp = positionLocal;
    const cork = mix(vec3(0.62, 0.36, 0.12), vec3(0.78, 0.5, 0.2), n01(lp.mul(12))).mul(step(0.3, n01(lp.mul(30))).mul(0.15).add(0.85));
    const paper = mix(vec3(0.82, 0.8, 0.74), vec3(0.18, 0.16, 0.15), smoothstep(1.35, 1.6, lp.x));   // charred ash end
    m.colorNode = mix(cork, paper, part);
    return m;
  },
  wrapper: () => {
    const m = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, roughness: 0.35 });
    const lp = positionLocal;
    const bands = fract(lp.x.mul(0.45).add(n01(lp.mul(0.8)).mul(0.4)));
    const print = mix(mix(vec3(0.75, 0.08, 0.2), vec3(0.95, 0.75, 0.1), step(0.55, bands)), vec3(0.08, 0.2, 0.6), step(0.85, bands));
    const faded = mix(print, vec3(0.6, 0.58, 0.55), 0.35);
    m.colorNode = select(frontFacing, faded, vec3(0.8, 0.8, 0.82));
    m.metalnessNode = select(frontFacing, float(0.1), float(1.0));
    m.roughnessNode = select(frontFacing, float(0.5), float(0.22));
    return m;
  },
  match: () => {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
    const lp = positionLocal;
    const wood = mix(vec3(0.72, 0.58, 0.36), vec3(0.6, 0.45, 0.26), n01(lp.mul(vec3(2, 30, 30))));
    m.colorNode = mix(wood, vec3(0.04, 0.035, 0.03), smoothstep(0.8, 1.9, lp.x));
    return m;
  },
};

// ------------------------------------------------------------------ build
export class Litter {
  constructor(scene: THREE.Scene) {
    const trunks = colliders.filter(c => c.kind === 'trunk');
    const crownOf = (t) => Math.min(1100, Math.max(260, t.blockR * 26));

    // ---- leaves
    const kinds = [leafGeometry(0), leafGeometry(1), leafGeometry(2)];
    const mat = leafMaterial();
    const lists = [[], [], []];
    const place = (x, z, under) => {
      if (inPond(x, z)) return;
      const kind = rng() < (under ? 0.55 : 0.25) ? 0 : rng() < 0.55 ? 1 : 2;
      const L = (kind === 2 ? R(6, 9) : R(7, 12)) * (under ? 1 : 0.9);
      const yaw = R(0, 6.283);
      const y = groundPose(x, z, yaw, 0.25, 0.1);
      lists[kind].push({ x, y, z, L, q: q.clone(), pal: Math.pow(rng(), under ? 0.8 : 1.3), decay: rng() * (under ? 1 : 0.5) });
    };
    for (const t of trunks) {
      const cr = crownOf(t);
      const n = Math.round(cr * 0.62);
      for (let i = 0; i < n; i++) {
        const a = R(0, 6.283), d = t.blockR * 1.3 + cr * Math.pow(rng(), 1.7);
        const x = t.x + Math.cos(a) * d, z = t.z + Math.sin(a) * d;
        if (Math.hypot(x - SPAWN.x, z - SPAWN.z) > 2600) continue;
        place(x, z, true);
        if (rng() < 0.25) for (let k = 0; k < 3; k++) place(x + R(-6, 6), z + R(-6, 6), true);   // drifts
      }
    }
    // blown leaves out in the meadow: sparse, gathered in drifts where the grass is thin
    for (let i = 0; i < 2600; i++) {
      const x = R(-1500, 1500), z = R(-1500, 1500);
      if (rng() > 1 - 0.75 * grassDensity(x, z)) continue;
      place(x, z, false);
      if (rng() < 0.3) for (let k = 0; k < 4; k++) place(x + R(-10, 10), z + R(-10, 10), false);
    }
    kinds.forEach((g, k) => {
      const list = lists[k];
      const leafA = new Float32Array(list.length * 3);
      const im = new THREE.InstancedMesh(g, mat, list.length);
      list.forEach((l, i) => {
        m4.compose(V(l.x, l.y, l.z), l.q, sc.set(l.L, l.L, l.L)); im.setMatrixAt(i, m4);
        leafA[i * 3] = l.pal; leafA[i * 3 + 1] = l.decay; leafA[i * 3 + 2] = rng();
        // walkable: a low, gently domed surface (rolled leaves stand taller)
        const top = k === 2 ? l.L * 0.14 : l.L * 0.045, r = l.L * (k === 2 ? 0.25 : 0.32);
        addCollider({ x: l.x, z: l.z, r, kind: 'leaf', height(px, pz) { const d2 = ((px - l.x) ** 2 + (pz - l.z) ** 2) / (r * r); return d2 >= 1 ? -Infinity : l.y + top * (1 - d2 * 0.6); } });
      });
      g.setAttribute('aLeaf', new THREE.InstancedBufferAttribute(leafA, 3));
      im.castShadow = true; im.receiveShadow = true; im.computeBoundingSphere();
      im.userData.clutter = true;
      scene.add(im);
    });
    this.leafCount = lists.reduce((a, l) => a + l.length, 0);
    this.trunks = trunks.map(t => [Math.round(t.x), Math.round(t.z), Math.round(t.blockR)]);

    // ---- twigs: bent sticks, two or three segments, climbable logs at this scale
    const twigGeos = [];
    const addTwig = (x, z, len, rad) => {
      if (inPond(x, z)) return;
      const yaw = R(0, 6.283), segs = rng() < 0.5 ? 2 : 3;
      let px = x, pz = z, a = yaw;
      for (let s = 0; s < segs; s++) {
        const l = len / segs, nx = px + Math.cos(a) * l, nz = pz + Math.sin(a) * l;
        const y0 = baseHeight(px, pz) + rad * 0.85, y1 = baseHeight(nx, nz) + rad * 0.85;
        const g = new THREE.CylinderGeometry(rad * (1 - s * 0.15) * 0.92, rad * (1 - s * 0.15), Math.hypot(l, y1 - y0) + rad * 0.5, 7, 1);
        g.deleteAttribute('uv');
        const mid = V((px + nx) / 2, (y0 + y1) / 2, (pz + nz) / 2), dir = V(nx - px, y1 - y0, nz - pz).normalize();
        q.setFromUnitVectors(UP, dir); m4.compose(mid, q, sc.set(1, 1, 1)); g.applyMatrix4(m4);
        twigGeos.push(g.toNonIndexed());
        const ax = px, az = pz, bx = nx, bz = nz, ya = y0, yb = y1, rr = rad;
        addCollider({ x: mid.x, z: mid.z, r: l / 2 + rad * 1.5, kind: 'twig', height(qx, qz) {
          const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((qx - ax) * dx + (qz - az) * dz) / (dx * dx + dz * dz)));
          const ex = ax + dx * t - qx, ez = az + dz * t - qz, d2 = ex * ex + ez * ez;
          return d2 >= rr * rr ? -Infinity : ya + (yb - ya) * t + Math.sqrt(rr * rr - d2);
        } });
        px = nx; pz = nz; a += R(-0.6, 0.6);
      }
    };
    for (const t of trunks) { const cr = crownOf(t); for (let i = 0; i < cr * 0.35; i++) { const a = R(0, 6.283), d = t.blockR * 1.5 + cr * Math.pow(rng(), 1.3); addTwig(t.x + Math.cos(a) * d, t.z + Math.sin(a) * d, R(5, 32), R(0.18, 0.7)); } }
    for (let i = 0; i < 260; i++) addTwig(R(-1500, 1500), R(-1500, 1500), R(4, 22), R(0.15, 0.5));
    addTwig(SPAWN.x + 22, SPAWN.z - 6, 18, 0.45);   // one right by the start: the first thing to climb
    const twigs = new THREE.Mesh(mergeGeometries(twigGeos), twigMaterial());
    twigs.castShadow = twigs.receiveShadow = true; scene.add(twigs);

    // ---- rubbish, mostly along the trail where people walk
    const trailPt = () => {
      const i = Math.floor(rng() * (TRAIL.length - 1)), t = rng();
      const [ax, az] = TRAIL[i], [bx, bz] = TRAIL[i + 1];
      const x = ax + (bx - ax) * t, z = az + (bz - az) * t, l = Math.hypot(bx - ax, bz - az);
      const off = R(-45, 45);
      return [x + (-(bz - az) / l) * off, z + ((bx - ax) / l) * off];
    };
    const spots = () => (rng() < 0.7 ? trailPt() : [R(-1400, 1400), R(-1400, 1400)]);
    const build = (geo, matFn, n, opts: any = {}) => {
      const parts = [];
      const extra = opts.at ? [...opts.at] : [];
      for (let i = 0; i < n + extra.length; i++) {
        const [x, z] = i < extra.length ? extra[i] : spots();
        if (inPond(x, z) || Math.hypot(x, z) > 1500 && i >= extra.length) continue;
        const flip = opts.flip && rng() < 0.4;
        const y = groundPose(x, z, R(0, 6.283), opts.tilt ?? 0.08, opts.sink ?? 0);
        if (flip) q.multiply(q2.setFromEuler(e.set(Math.PI, 0, 0)));
        const g = geo.clone();
        if (opts.color) { const c = opts.color[Math.floor(rng() * opts.color.length)]; const col = new Float32Array(g.attributes.position.count * 3); for (let k = 0; k < col.length; k += 3) { col[k] = c[0]; col[k + 1] = c[1]; col[k + 2] = c[2]; } g.setAttribute('color', new THREE.BufferAttribute(col, 3)); }
        const yy = flip ? y + (opts.flipLift ?? 0) : y;
        m4.compose(V(x, yy, z), q, sc.set(1, 1, 1)); g.applyMatrix4(m4);
        parts.push(g);
        if (opts.collider) addCollider(opts.collider(x, yy, z, flip));
      }
      if (!parts.length) return;
      const mesh = new THREE.Mesh(mergeGeometries(parts), matFn());
      mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh);
    };
    const near = (dx, dz) => [SPAWN.x + dx, SPAWN.z + dz];
    build(crownCap(), MAT.cap, 22, {
      at: [near(16, -14)], flip: true, flipLift: 0.62,
      color: [[0.6, 0.05, 0.04], [0.05, 0.25, 0.1], [0.75, 0.6, 0.15], [0.08, 0.12, 0.35], [0.85, 0.85, 0.82]],
      // upright: a flat-topped drum; flipped: a cup the bug can walk into
      collider: (x, y, z, flip) => ({ x, z, r: 1.8, kind: 'cap', height(px, pz) { const d = Math.hypot(px - x, pz - z); if (d > 1.75) return -Infinity; return flip ? (d > 1.5 ? y : y - 0.5) : y + 0.62; } }),
    });
    build(ringPull(), MAT.alu, 14, { at: [near(-20, -10)], sink: 0.02 });
    build(butt(), MAT.butt, 30, { at: [near(-12, 22)], collider: (x, y, z) => ({ x, z, r: 1.7, kind: 'butt', height(px, pz) { const d = Math.hypot(px - x, pz - z); return d > 1.6 ? -Infinity : y + 0.65; } }) });
    build(wrapper(), MAT.wrapper, 10, { tilt: 0.15 });
    build(match(), MAT.match, 16, {});
  }
}
