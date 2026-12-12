// @ts-nocheck
// Flora: trees, backdrop tree line, clover, dandelions (climbable), ferns, leaf litter, acorns,
// twigs, aphids and seeds. All geometry and materials are procedural (TSL), no textures.
// Units: 1 = 1 cm.
import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, float, mix, smoothstep, clamp, abs, sin, max, step, fract, hash, uv, attribute,
  positionLocal, positionWorld, instanceIndex, PI, vec4, output, fwidth, length,
} from 'three/tsl';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../core/noise';
import { N, baseHeight, addCollider, grassDensity, POND, OAK, SPAWN } from './world';
import { QUALITY } from '../render/quality';
import { bumpFromHeight, n01, fbm01 } from './terrain';
import { ENV } from './grass';
import { TRANSLUCENCY_DAY } from '../render/atmos';

export const stalks: any[] = [];   // climbable: {pts, r, top, kind, clock}
export const foods: any[] = [];    // {p, kind, value, alive, radius, item?}

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const rng = mulberry32(4242);
const R = (a, b) => a + (b - a) * rng();
const qY = (a, tx = 0, tz = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(tx, a, tz));
const S = (s) => V(s, s, s);

// ---------------------------------------------------------------- geometry helpers
function colorize(g, fn) {
  const p = g.attributes.position, n = p.count;
  const c = new Float32Array(n * 3), v = new THREE.Vector3(), col = new THREE.Color();
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(p, i); fn(v, col, i); c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function strip(g) {
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color', 'uv', 'aPart'].includes(k)) g.deleteAttribute(k);
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.attributes.color) colorize(g, (v, c) => c.setRGB(1, 1, 1));
  return g.index ? g.toNonIndexed() : g;
}
/** Tapered tube along a polyline. uv = (around, length in cm). Optional bark ridges. */
function tube(points, radii, radial = 8, seed = 0, baseY = -1e4, ridges = true) {
  const pos = [], nor = [], uvs = [], idx = [];
  const t = V(0, 0, 0), nA = V(0, 0, 0), bA = V(0, 0, 0), v = V(0, 0, 0);
  let prevN = null, len = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i < points.length - 1) t.subVectors(points[i + 1], p).normalize(); else t.subVectors(p, points[i - 1]).normalize();
    if (!prevN) nA.crossVectors(t, Math.abs(t.y) > 0.9 ? V(1, 0, 0) : V(0, 1, 0)).normalize();
    else nA.copy(prevN).addScaledVector(t, -prevN.dot(t)).normalize();
    prevN = nA.clone();
    bA.crossVectors(t, nA).normalize();
    if (i > 0) len += points[i].distanceTo(points[i - 1]);
    for (let r = 0; r <= radial; r++) {
      const a = (r / radial) * Math.PI * 2;
      v.set(0, 0, 0).addScaledVector(nA, Math.cos(a)).addScaledVector(bA, Math.sin(a));
      const ridge = ridges ? 1 + 0.06 * Math.sin(a * 7 + len * 0.02 + seed) + 0.04 * N.n2(a * 2 + seed, len * 0.03) : 1;
      const rr = radii[i] * ridge;
      pos.push(p.x + v.x * rr, p.y + v.y * rr, p.z + v.z * rr);
      nor.push(v.x, v.y, v.z);
      uvs.push(r / radial, len);
    }
  }
  for (let i = 0; i < points.length - 1; i++) for (let r = 0; r < radial; r++) {
    const a = i * (radial + 1) + r, b = a + radial + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('aBaseY', new THREE.BufferAttribute(new Float32Array(pos.length / 3).fill(baseY), 1));
  g.setIndex(idx);
  return g;
}

/** Instanced meshes grouped by grid cell so frustum culling works per patch. */
/** Mark meshes as ground clutter (hidden in the pond reflection, where they would never be visible). */
const clutter = (arr) => { arr.forEach(m => (m.userData.clutter = true)); return arr; };
/** Scattered plant groups (4 m cells), hidden beyond a draw distance: small plants that far are lost in the grass. */
export const CULL: THREE.InstancedMesh[] = [];
let cullTick = 0;
export function cullFlora(cam: THREE.Vector3) {
  if ((cullTick++ & 7) !== 0) return;
  const R = 1500 * QUALITY.drawDist;
  for (const m of CULL) { const s = m.boundingSphere!; m.visible = Math.hypot(s.center.x - cam.x, s.center.z - cam.z) - s.radius < R; }
}
function scatter(scene, geo, mat, items, cell = 400, cast = true) {
  const groups = new Map();
  for (const it of items) {
    const k = Math.floor(it.p.x / cell) + ',' + Math.floor(it.p.z / cell);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const meshes = [], m4 = new THREE.Matrix4();
  for (const list of groups.values()) {
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((it, i) => { m4.compose(it.p, it.q, it.s); im.setMatrixAt(i, m4); it.mesh = im; it.index = i; });
    im.castShadow = cast; im.receiveShadow = true;
    im.computeBoundingSphere();
    scene.add(im); meshes.push(im);
    CULL.push(im);
  }
  return meshes;
}

// ---------------------------------------------------------------- materials
/** Wind sway in local space: bends with height², phase from the instance. */
const sway = (k) => Fn(() => {
  const p = positionLocal.toVar();
  const h = max(p.y, 0);
  const ph = hash(instanceIndex).mul(6.283);
  const sw = sin(ENV.time.mul(1.4).add(ph)).mul(0.6).add(sin(ENV.time.mul(2.9).add(ph.mul(1.7))).mul(0.25)).mul(ENV.windStrength);
  p.x.addAssign(sw.mul(h).mul(h).mul(k));
  p.z.addAssign(sw.mul(h).mul(h).mul(k * 0.6));
  return p;
})();

/** Vertex-coloured plant tissue with optional back-lit translucency. */
function plantMat({ trans = 0, rough = 0.55, double = true, swayK = 0, tint = [1.0, 1.15, 0.4], detail = 3.0 } = {}) {
  const m = trans > 0 ? new THREE.MeshSSSNodeMaterial() : new THREE.MeshStandardNodeMaterial();
  m.side = double ? THREE.DoubleSide : THREE.FrontSide;
  m.roughness = rough;
  const vc = attribute('color', 'vec3');
  const nz = n01(positionWorld.mul(detail));
  m.colorNode = vc.mul(nz.mul(0.25).add(0.85));
  m.normalNode = bumpFromHeight(n01(positionWorld.mul(detail * 6)).mul(0.01), 1.0);
  if (swayK) m.positionNode = sway(swayK);
  if (trans > 0) {
    m.thicknessColorNode = vc.mul(vec3(...tint)).mul(trans);
    m.thicknessDistortionNode = float(0.3);
    m.thicknessAmbientNode = float(0.0);
    m.thicknessAttenuationNode = float(0.9);
    m.thicknessPowerNode = float(2.5);
    m.thicknessScaleNode = float(6.0).mul(TRANSLUCENCY_DAY);
  }
  return m;
}

/** Bark: vertical plates, fissures, lichen, moss collar near the ground. */
export function barkMaterial(color = [0.16, 0.13, 0.1]) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92 });
  const u = uv();
  const baseY = attribute('aBaseY', 'float');
  const bu = vec2(u.x.mul(6.0), u.y.mul(0.025));
  const cr = n01(vec2(bu.x.mul(3.0).add(n01(bu.mul(vec2(1.0, 3.0))).mul(2.0)), bu.y.mul(2.0)));
  const plates = smoothstep(0.35, 0.6, cr);
  const fine = n01(bu.mul(vec2(30.0, 40.0)));
  const lich = smoothstep(0.62, 0.75, fbm01(positionWorld.xz.mul(0.02).add(positionWorld.y.mul(0.013)), 3));
  const collar = smoothstep(40.0, 0.0, positionWorld.y.sub(baseY));
  m.colorNode = Fn(() => {
    let c: any = vec3(...color).mul(plates.mul(0.9).add(0.4)).mul(n01(positionWorld.xy.mul(0.3)).mul(0.4).add(0.8));
    c = c.mul(fine.mul(0.3).add(0.85));
    c = mix(c, vec3(0.32, 0.38, 0.22), lich.mul(0.8));
    c = mix(c, vec3(0.12, 0.2, 0.05), collar.mul(0.5));
    return c;
  })();
  m.normalNode = bumpFromHeight(plates.mul(2.5).add(fine.mul(0.3)), 0.9);
  m.aoNode = clamp(positionWorld.y.sub(baseY).mul(0.004).add(0.45), 0.45, 1.0);
  return m;
}

/** Tree leaf drawn in the fragment stage: lobed outline (mask), midrib and side veins. */
function treeLeafMat(a, b, swayOn = true) {
  const m = new THREE.MeshSSSNodeMaterial({ side: THREE.DoubleSide, roughness: 0.7 });
  m.specularIntensity = 0.25;
  const u = uv();
  const q = u.mul(2.0).sub(1.0);
  const yy = u.y;
  const wdt = sin(yy.mul(PI)).mul(sin(yy.mul(25.0)).mul(0.12).add(0.55)).mul(float(1).sub(yy.mul(0.3)));
  // Pixel-width antialiased outline + alpha-to-coverage (4x MSAA). When a leaf shrinks to a few pixels its
  // outline can't be resolved: blend to its average coverage so distant canopy reads as soft foliage
  // instead of flickering leaf/sky speckle (which depth-of-field would then turn into a field of bokeh dots).
  const px = fwidth(u.y);                                       // leaf lengths per pixel
  const edge = clamp(wdt.sub(abs(q.x)).div(max(fwidth(q.x).mul(1.2), 1e-4)).add(0.5), 0.0, 1.0);
  const tiny = smoothstep(0.12, 0.45, px);
  m.opacityNode = mix(edge, float(0.8), tiny);
  m.alphaTest = 0.5;
  m.alphaToCoverage = true;
  const vein = float(1).sub(smoothstep(0.0, 0.04, abs(q.x))).mul(float(1).sub(tiny));
  const side = float(1).sub(smoothstep(0.0, 0.03, abs(fract(yy.mul(7.0).sub(abs(q.x).mul(2.5))).sub(0.5)).mul(0.3))).mul(float(1).sub(tiny));
  const lc = mix(vec3(...a), vec3(...b), mix(attribute('aLc', 'float'), float(0.45), tiny.mul(0.6)));
  const col = lc.mul(vein.mul(0.25).add(0.85).add(side.mul(0.08)));
  m.colorNode = col;
  m.normalNode = bumpFromHeight(vein.mul(0.02).add(side.mul(0.005)), 1.0);
  if (swayOn) m.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    // far leaves grow (up to 2.4x) so the crown stays dense where single leaves are sub-pixel
    const dist = length(attribute('aCtr', 'vec3').sub(ENV.eye));
    p.mulAssign(clamp(dist.div(1200), 1.0, 2.4));
    const ph = hash(instanceIndex).mul(6.283);
    const sw = sin(ENV.time.mul(1.3).add(ph)).mul(ENV.windStrength);
    const fl = sin(ENV.time.mul(7.0).add(ph.mul(3.0))).mul(ENV.windStrength).mul(0.3);
    p.x.addAssign(sw.mul(p.y).mul(0.15));
    p.z.addAssign(sw.mul(0.6).add(fl).mul(p.y).mul(0.1));
    return p;
  })();
  m.thicknessColorNode = col.mul(vec3(1.1, 1.25, 0.4));
  m.thicknessDistortionNode = float(0.3);
  m.thicknessAmbientNode = float(0.0);
  m.thicknessAttenuationNode = float(0.9);
  m.thicknessPowerNode = float(3.0);
  m.thicknessScaleNode = float(4.0).mul(TRANSLUCENCY_DAY);
  return m;
}

/** Fallen leaf: lobed outline, autumn palette, rot patches, curled geometry. */
function litterMat() {
  const m = new THREE.MeshSSSNodeMaterial({ side: THREE.DoubleSide, roughness: 0.75 });
  const u = uv();
  const q = u.mul(2.0).sub(1.0);
  const yy = u.y;
  const seed = hash(instanceIndex.add(911));
  const lobes = sin(yy.mul(22.0).add(seed.mul(6.0))).mul(0.13).add(0.5);
  const wdt = sin(yy.mul(PI)).mul(lobes).mul(float(1.1).sub(yy.mul(0.35)));
  // soft edge field + alpha-to-coverage (4x MSAA): antialiased leaf outlines instead of glittering hard cut-outs
  m.opacityNode = clamp(wdt.sub(abs(q.x)).mul(6.0).add(0.5), 0.0, 1.0);
  m.alphaTest = 0.5;
  m.alphaToCoverage = true;
  const rot = smoothstep(0.55, 0.85, n01(u.mul(7.0).add(seed.mul(31.0))));
  const vein = float(1).sub(smoothstep(0.0, 0.03, abs(q.x)));
  const sv = float(1).sub(smoothstep(0.0, 0.025, abs(fract(yy.mul(8.0).sub(abs(q.x).mul(2.0))).sub(0.5)).mul(0.25)));
  const col = Fn(() => {
    let c: any = mix(vec3(0.42, 0.2, 0.05), vec3(0.6, 0.4, 0.1), seed);
    c = mix(c, vec3(0.3, 0.26, 0.12), step(0.8, seed));            // some still olive
    c = mix(c, vec3(0.22, 0.12, 0.05), rot.mul(0.8));
    return c.mul(vein.mul(0.35).add(0.85).add(sv.mul(0.15)));
  })();
  m.colorNode = col;
  m.normalNode = bumpFromHeight(vein.mul(0.3).add(sv.mul(0.1)).sub(rot.mul(0.1)), 1.0);
  m.thicknessColorNode = col.mul(vec3(1.3, 0.9, 0.4)).mul(0.6);
  m.thicknessDistortionNode = float(0.3);
  m.thicknessAmbientNode = float(0.0);
  m.thicknessAttenuationNode = float(0.9);
  m.thicknessPowerNode = float(2.5);
  m.thicknessScaleNode = float(4.0).mul(TRANSLUCENCY_DAY);
  return m;
}

// ---------------------------------------------------------------- plant shapes
function heartLeaflet(len, wid) {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(wid * 0.6, len * 0.1, wid * 0.75, len * 0.75, wid * 0.32, len);
  s.quadraticCurveTo(wid * 0.1, len * 1.02, 0, len * 0.86);
  s.quadraticCurveTo(-wid * 0.1, len * 1.02, -wid * 0.32, len);
  s.bezierCurveTo(-wid * 0.75, len * 0.75, -wid * 0.6, len * 0.1, 0, 0);
  const g = new THREE.ShapeGeometry(s, 10);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, -(x * x) * 0.12 + y * 0.05); }
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  colorize(g, (v, c) => {
    const ax = Math.abs(v.x) / wid, ay = -v.z / len;
    const chevron = Math.max(0, 1 - Math.abs(ay - 0.45 - ax * 0.6) / 0.07);   // pale clover chevron
    const vein = Math.max(0, 1 - Math.abs(v.x) / 0.05);
    c.setRGB(0.06, 0.19, 0.03).lerp(new THREE.Color(0.3, 0.44, 0.2), chevron * 0.65 + vein * 0.3);
  });
  return g;
}
/** Clover with stem height 1 (instances scale y); leaflets flattened so stretching keeps them flat. */
function cloverGeometry() {
  const parts = [];
  const stem = new THREE.CylinderGeometry(0.06, 0.08, 1, 5, 4); stem.translate(0, 0.5, 0);
  colorize(stem, (v, c) => c.setRGB(0.15, 0.25, 0.08));
  parts.push(strip(stem));
  for (let k = 0; k < 3; k++) {
    const l = heartLeaflet(1.6, 1.4);
    l.scale(1, 0.08, 1);
    l.rotateY(k * Math.PI * 2 / 3);
    l.translate(0, 1, 0);
    parts.push(strip(l));
  }
  return mergeGeometries(parts);
}
function dandelionLeaf(len) {
  const s = new THREE.Shape(), pts = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const w = Math.sin(t * Math.PI) * 2.2 * (1 - t * 0.3) * (0.5 + 0.5 * Math.abs(Math.sin(t * 6 * Math.PI)));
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
  colorize(g, (v, c) => { const mid = Math.max(0, 1 - Math.abs(v.x) / 0.15); c.setRGB(0.08 + mid * 0.24, 0.22 + mid * 0.16, 0.04 + mid * 0.16); });
  return g;
}
const tagPart = (g, part) => { g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(part), 1)); return g; };
/**
 * Dandelion capitulum. Flower: ~230 strap-shaped ligule florets in 6 whorls, outer ones long and splayed,
 * inner ones short, upright and cupped, the innermost tipped with curled bifid styles.
 * Clock: ~150 achenes on fine stalks, each topped with a filament pappus (shaped in the material).
 * aPart: 0 ligule (uv-shaped), 1 vertex-coloured solid, 2 pappus (filament mask).
 */
function flowerHead(clock) {
  const parts = [];
  if (!clock) {
    for (let layer = 0; layer < 6; layer++) {
      const n = 22 + layer * 9, len = 2.0 * (1 - layer * 0.14), tilt = 0.1 + layer * 0.19, w = 0.26 - layer * 0.02;   // tips trace a low dome
      for (let i = 0; i < n; i++) {
        const f = new THREE.PlaneGeometry(w, len, 2, 5);
        f.translate(0, len / 2, 0);
        const p = f.attributes.position;
        for (let k = 0; k < p.count; k++) {
          const x = p.getX(k), y = p.getY(k) / len;
          p.setZ(k, -(y * y) * len * 0.12 + (x / w) * (x / w) * w * 0.5);   // arch along, cup across
        }
        f.rotateX(-Math.PI / 2 + tilt + (rng() - 0.5) * 0.12);
        f.rotateY(i / n * Math.PI * 2 + layer * 0.37 + (rng() - 0.5) * 0.08);
        f.translate(0, 0.05 + layer * 0.1, 0);
        f.computeVertexNormals();
        colorize(f, (v, c) => c.setRGB(layer / 5, rng(), 0));
        parts.push(tagPart(strip(f), 0));
        if (layer >= 4 && rng() < 0.45) {                      // curled two-armed style
          const tipA = i / n * Math.PI * 2 + layer * 0.37, r0 = Math.cos(tilt) * len * 0.9;
          for (const sgn of [-1, 1]) {
            const pts = []; for (let k = 0; k <= 4; k++) { const t = k / 4; pts.push(V(Math.cos(tipA) * (r0 * 0.7 + t * 0.12) + Math.sin(tipA) * sgn * t * t * 0.1, 0.05 + layer * 0.1 + Math.sin(tilt) * len * 0.75 + t * 0.32 - t * t * 0.12, Math.sin(tipA) * (r0 * 0.7 + t * 0.12) - Math.cos(tipA) * sgn * t * t * 0.1)); }
            const st = tube(pts, pts.map((_, k) => 0.007 - k * 0.0008), 3, 0, -1e4, false);
            colorize(st, (v, c) => c.setRGB(0.85, 0.62, 0.04));
            parts.push(tagPart(strip(st), 1));
          }
        }
      }
    }
    const cup = new THREE.SphereGeometry(0.75, 12, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
    colorize(cup, (v, c) => c.setRGB(0.1, 0.2, 0.05));
    parts.push(tagPart(strip(cup), 1));
    for (let i = 0; i < 18; i++) {                            // reflexed involucral bracts under the head
      const br = new THREE.PlaneGeometry(0.18, 1.3, 1, 3); br.translate(0, -0.65, 0);
      const p = br.attributes.position; for (let k = 0; k < p.count; k++) p.setZ(k, p.getY(k) * p.getY(k) * 0.35);
      br.rotateX(0.5 + rng() * 0.4); br.rotateY(i / 18 * Math.PI * 2); br.translate(0, -0.1, 0); br.computeVertexNormals();
      colorize(br, (v, c) => c.setRGB(0.13, 0.24, 0.06));
      parts.push(tagPart(strip(br), 1));
    }
  } else {
    const n = 150;
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 1.7, r = Math.sqrt(Math.max(0, 1 - y * y));
      const a = i * 2.39996;
      const d = V(Math.cos(a) * r, y, Math.sin(a) * r);
      const ach = new THREE.CylinderGeometry(0.03, 0.012, 0.35, 4); ach.translate(0, 0.17, 0);   // the seed itself
      const st = new THREE.CylinderGeometry(0.008, 0.008, 2.4, 3); st.translate(0, 1.55, 0);
      const para = new THREE.ConeGeometry(0.6, 0.18, 24, 1, true); para.rotateX(Math.PI); para.translate(0, 2.8, 0);
      colorize(ach, (v, c) => c.setRGB(0.3, 0.22, 0.12)); colorize(st, (v, c) => c.setRGB(0.88, 0.88, 0.84)); colorize(para, (v, c) => c.setRGB(1, 1, 0.97));
      const g = mergeGeometries([tagPart(strip(ach), 1), tagPart(strip(st), 1), tagPart(strip(para), 2)]);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d));
      g.translate(d.x * 0.4, d.y * 0.4, d.z * 0.4);
      parts.push(g);
    }
    const core = new THREE.SphereGeometry(0.45, 10, 8); colorize(core, (v, c) => c.setRGB(0.25, 0.18, 0.1)); parts.push(tagPart(strip(core), 1));
  }
  return mergeGeometries(parts);
}

/** Capitulum material: ligule shape/colour from uv (aPart 0), plain vertex colour (1), pappus filaments (2). */
function capitulumMat() {
  const m = new THREE.MeshSSSNodeMaterial({ side: THREE.DoubleSide, roughness: 0.55 });
  m.specularIntensity = 0.35;
  const u = uv(), part = attribute('aPart', 'float'), vc = attribute('color', 'vec3');
  const isLig = float(1).sub(step(0.5, part)), isPap = step(1.5, part);
  // ligule: five-toothed tip, faint parallel veins, paler base, deeper yellow toward the centre
  const across = abs(u.x.sub(0.5)).mul(2.0);
  const teeth = abs(sin(u.x.mul(PI).mul(5.0))).mul(0.03);
  const ligA = clamp(float(0.95).sub(teeth).sub(u.y).mul(40.0).add(0.5), 0, 1).mul(clamp(float(1.0).sub(across).mul(30.0), 0, 1).max(step(u.y, 0.9)));
  // pappus: fine radial filaments around the cone, thinning toward the rim
  const fil = abs(fract(u.x.mul(48.0)).sub(0.5)).mul(2.0);
  const papA = clamp(float(0.12).add(u.y.mul(0.12)).sub(fil).mul(12.0).add(0.5), 0, 1).mul(clamp(float(1).sub(u.y).mul(8.0), 0, 1).max(0.3));
  m.opacityNode = mix(mix(1.0, ligA, isLig), papA, isPap);
  m.alphaTest = 0.5;
  m.alphaToCoverage = true;
  const veins = sin(u.x.mul(PI).mul(9.0)).mul(0.5).add(0.5);
  const yel = mix(vec3(0.95, 0.66, 0.015), vec3(0.93, 0.5, 0.0), vc.x);   // physically plausible petal albedo (AgX bleaches anything brighter)                // outer -> inner
  const lig = mix(vec3(0.8, 0.66, 0.12), yel, smoothstep(0.0, 0.25, u.y)).mul(veins.mul(0.05).add(0.95)).mul(vc.y.mul(0.08).add(0.94));
  const col = mix(vc, lig, isLig);
  m.colorNode = col;
  m.roughnessNode = mix(0.6, 0.45, isLig);
  m.normalNode = bumpFromHeight(veins.mul(0.004).mul(isLig), 1.0);
  m.thicknessColorNode = col.mul(vec3(1.0, 0.8, 0.2));
  m.thicknessDistortionNode = float(0.25);
  m.thicknessAmbientNode = float(0.0);
  m.thicknessAttenuationNode = float(0.9);
  m.thicknessPowerNode = float(3.0);
  m.thicknessScaleNode = float(2.5).mul(TRANSLUCENCY_DAY);
  return m;
}
function fernGeometry() {
  const parts = [];
  for (let f = 0; f < 7; f++) {
    const yaw = f / 7 * Math.PI * 2, len = 45 + f * 3, spine = [];
    for (let i = 0; i <= 12; i++) { const t = i / 12; spine.push(V(Math.cos(yaw) * t * len * 0.8, Math.sin(t * 2.2) * len * 0.45, Math.sin(yaw) * t * len * 0.8)); }
    const sg = tube(spine, spine.map((_, i) => 0.25 * (1 - i / 14)), 4, 0, -1e4, false);
    colorize(sg, (v, c) => c.setRGB(0.15, 0.22, 0.06)); parts.push(strip(sg));
    for (let i = 1; i < 12; i++) {
      const t = i / 12, pl = (1 - t) * 7 + 1.5;
      for (const sd of [-1, 1]) {
        const g = new THREE.PlaneGeometry(1.4, pl, 1, 3); g.translate(0, pl / 2, 0);
        const pp = g.attributes.position; for (let k = 0; k < pp.count; k++) { const y = pp.getY(k); pp.setX(k, pp.getX(k) * (1 - y / pl * 0.7)); pp.setZ(k, -y * y * 0.02); }
        g.rotateX(-Math.PI / 2 + 0.2); g.rotateY(yaw); g.rotateY(sd > 0 ? -Math.PI / 2 : Math.PI / 2);
        g.translate(spine[i].x, spine[i].y, spine[i].z);
        g.computeVertexNormals();
        colorize(g, (v, c) => c.setRGB(0.09, 0.24, 0.04));
        parts.push(strip(g));
      }
    }
  }
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------- trees
/**
 * Recursive tree. scale sets height/spread, girth thins the trunk relative to scale (real trees are
 * slender: a 22 m oak has a ~1.5 m trunk), depth adds branch orders so big crowns stay full.
 */
function buildTree(r, x, z, scale, kind, o: any = {}) {
  const girth = o.girth ?? 1, maxDepth = o.depth ?? 3, perTip = o.perTip ?? [320, 120], spread = o.spread ?? 110, firstLimb = o.firstLimb ?? 0.42;
  const y0 = baseHeight(x, z) - 6;
  const geos = [], tips = [], mids = [];
  function branch(p, dir, len, rad, depth) {
    const pts = [], rs = [];
    const seg = Math.max(3, Math.round(len / 60));
    const cur = p.clone(), d = dir.clone();
    for (let i = 0; i <= seg; i++) {
      pts.push(cur.clone()); rs.push(rad * (1 - 0.55 * i / seg));
      d.x += (r() - 0.5) * 0.18; d.z += (r() - 0.5) * 0.18; d.y += depth === 0 ? 0.02 : -0.04 * (kind === 'oak' ? 1 : 0.3); d.normalize();
      cur.addScaledVector(d, len / seg);
    }
    geos.push(tube(pts, rs, Math.max(5, Math.round(16 - depth * 3)), r() * 10, y0 + 6));
    if (depth >= maxDepth - 1) for (let i = 1; i < pts.length; i++) mids.push(pts[i].clone());
    if (depth >= maxDepth || rad < 1.2) { tips.push({ p: cur.clone(), d: d.clone() }); return; }
    const kids = depth === 0 ? 6 : 3 + Math.floor(r() * 2);
    for (let k = 0; k < kids; k++) {
      const tt = depth === 0 ? firstLimb + (0.97 - firstLimb) * (k / kids) : 0.3 + r() * 0.7;
      const idx = Math.min(pts.length - 1, Math.floor(tt * (pts.length - 1)));
      const a = r() * Math.PI * 2;
      const nd = V(Math.cos(a), depth === 0 ? 0.35 + r() * 0.5 : r() * 0.8 - 0.1, Math.sin(a)).normalize().lerp(d, 0.25).normalize();
      branch(pts[idx], nd, len * (0.5 + r() * 0.2), rs[idx] * 0.55, depth + 1);
    }
  }
  const trunkH = (kind === 'oak' ? 520 : 750) * scale;
  for (let k = 0; k < 7; k++) {                     // buttress roots
    const a = k / 7 * Math.PI * 2 + r();
    const pts = [], rs = [];
    for (let i = 0; i <= 7; i++) {
      const t = i / 7;
      const g2 = scale * girth;
      const px = x + Math.cos(a) * t * 150 * g2, pz = z + Math.sin(a) * t * 150 * g2;
      pts.push(V(px, Math.max(baseHeight(px, pz) - 3, y0 + 80 * g2 * (1 - t) * (1 - t) + 3), pz));
      rs.push((26 - 22 * t) * g2);
    }
    geos.push(tube(pts, rs, 9, r() * 10, y0 + 6));
  }
  branch(V(x, y0, z), V(0, 1, 0), trunkH, 38 * scale * girth, 0);
  const leaves = [];
  for (const t of tips) {
    const n = perTip[0] + Math.floor(r() * perTip[1]);
    for (let i = 0; i < n; i++) {
      const o = V(r() - 0.5, r() - 0.25, r() - 0.5).multiplyScalar(spread * Math.cbrt(r()));
      leaves.push({ p: t.p.clone().add(o), r: r() * 6.28, tilt: r(), c: r() });
    }
  }
  for (const mp of mids) {
    for (let i = 0; i < 14; i++) {
      const o = V(r() - 0.5, r() - 0.3, r() - 0.5).multiplyScalar(spread * 0.6);
      leaves.push({ p: mp.clone().add(o), r: r() * 6.28, tilt: r(), c: r() * 0.6 });
    }
  }
  return { wood: mergeGeometries(geos), leaves, tips, scale, girth };
}

export class Flora {
  constructor(private scene: THREE.Scene) {
    if (QUALITY.trees) { this.trees(); this.backdrop(); }
    this.twigs();
  }
  /** Ground plants are placed after the heightfield exists (they avoid dense grass etc.). */
  plants() {
    this.clover();
    this.dandelions();
    this.ferns();
    this.litter();
    this.acorns();
    this.seeds();
  }

  trees() {
    const r = mulberry32(99);
    const bark = barkMaterial();
    const leafM = treeLeafMat([0.035, 0.1, 0.015], [0.11, 0.21, 0.035]);
    const leafG = new THREE.PlaneGeometry(10, 13, 1, 2); leafG.translate(0, 6.5, 0);
    // [x, z, scale, kind, options]. Hero oak ~22 m tall, 22 m crown, ~1.5 m trunk; others 18-30 m.
    const hero = { girth: 0.72, depth: 4, perTip: [240, 90], spread: 175, firstLimb: 0.3, leaf: 1.6 };
    const far = { girth: 0.72, depth: 3, perTip: [520, 160], spread: 260, firstLimb: 0.32, leaf: 2.6 };
    const spots: any[] = [
      [OAK.x, OAK.z, 2.9, 'oak', hero],
      [-1500, -900, 2.5, 'oak', far], [1700, -1400, 2.3, 'ash', far], [2100, 700, 2.8, 'oak', far], [-2600, 2300, 2.2, 'ash', far],
      [600, 2100, 2.6, 'oak', far], [-600, -2200, 2.4, 'ash', far], [2600, -300, 2.4, 'oak', far], [-2700, 200, 2.7, 'oak', far], [1200, 1700, 2.1, 'ash', far],
    ];
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    for (const [x, z, s, kind, opt] of spots) {
      const t = buildTree(r, x, z, s, kind, opt);
      const wood = new THREE.Mesh(t.wood, bark);
      wood.castShadow = wood.receiveShadow = true;
      this.scene.add(wood);
      const count = t.leaves.length;
      const lg = leafG.clone();
      const lc = new Float32Array(count);
      const ctr = new Float32Array(count * 3);
      const im = new THREE.InstancedMesh(lg, leafM, count);
      t.leaves.forEach((l, i) => {
        ctr[i * 3] = l.p.x; ctr[i * 3 + 1] = l.p.y; ctr[i * 3 + 2] = l.p.z;
        e.set(-0.6 - l.tilt * 1.4, l.r, (r() - 0.5) * 0.8);
        q.setFromEuler(e);
        const sc = (0.8 + r() * 0.5) * opt.leaf;   // leaves stay leaf-sized (~10-20 cm), not tree-scaled
        m4.compose(l.p, q, S(sc));
        im.setMatrixAt(i, m4);
        lc[i] = l.c;
      });
      lg.setAttribute('aLc', new THREE.InstancedBufferAttribute(lc, 1));
      lg.setAttribute('aCtr', new THREE.InstancedBufferAttribute(ctr, 3));
      im.castShadow = im.receiveShadow = true;
      im.computeBoundingSphere();
      im.boundingSphere.radius *= 1.3;   // room for the distance growth
      this.scene.add(im);
      const tr = 38 * s * opt.girth;
      addCollider({ x, z, r: tr * 1.4, block: true, blockR: tr, kind: 'trunk', height: () => -Infinity, noGrass: true, footR: tr * 2.2 });
    }
  }

  /**
   * Distant tree line, 40-70 m out: real trees from the same generator as the oak.
   * Five templates (wood + merged leaf cards) are instanced ~150 times; scene fog supplies the haze.
   */
  backdrop() {
    const r = mulberry32(7);
    const bark = barkMaterial([0.13, 0.11, 0.09]);
    const leafM = treeLeafMat([0.03, 0.085, 0.015], [0.09, 0.18, 0.03], false);
    const card = new THREE.PlaneGeometry(10, 13); card.translate(0, 6.5, 0);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    const templates = [];
    for (let k = 0; k < 5; k++) {
      const kind = k % 2 ? 'ash' : 'oak';
      const t = buildTree(r, 0, 0, 2.2 + r() * 0.6, kind, { girth: 0.72, depth: 3, perTip: [150, 60], spread: 280, firstLimb: 0.3 });
      const y0 = baseHeight(0, 0);
      t.wood.translate(0, -y0, 0);
      t.wood.deleteAttribute('aBaseY');
      t.wood.setAttribute('aBaseY', new THREE.BufferAttribute(new Float32Array(t.wood.attributes.position.count).fill(0), 1));
      // merge leaf cards into one geometry (~70 cm cards: individual leaves are sub-pixel at 50 m).
      // A third of the cards at ~1.7x size: same crown coverage, a third of the triangles.
      const kept = t.leaves.filter((_, i) => i % 3 === 0);
      const n = kept.length, per = card.attributes.position.count, idx = card.index.array;
      const pos = new Float32Array(n * per * 3), nor = new Float32Array(n * per * 3), uvs = new Float32Array(n * per * 2), lc = new Float32Array(n * per), ind = [];
      const v = new THREE.Vector3(), nv = new THREE.Vector3(), nm = new THREE.Matrix3();
      kept.forEach((l, i) => {
        e.set(-0.6 - l.tilt * 1.4, l.r, (r() - 0.5) * 0.8); q.setFromEuler(e);
        m4.compose(l.p.clone().setY(l.p.y - y0), q, S((3.2 + r() * 1.6) * 1.7)); nm.getNormalMatrix(m4);
        for (let j = 0; j < per; j++) {
          v.fromBufferAttribute(card.attributes.position, j).applyMatrix4(m4); v.toArray(pos, (i * per + j) * 3);
          nv.fromBufferAttribute(card.attributes.normal, j).applyMatrix3(nm).normalize(); nv.toArray(nor, (i * per + j) * 3);
          uvs[(i * per + j) * 2] = card.attributes.uv.getX(j); uvs[(i * per + j) * 2 + 1] = card.attributes.uv.getY(j);
          lc[i * per + j] = l.c;
        }
        for (let j = 0; j < idx.length; j++) ind.push(idx[j] + i * per);
      });
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      lg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      lg.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      lg.setAttribute('aLc', new THREE.BufferAttribute(lc, 1));
      lg.setIndex(ind);
      templates.push({ wood: t.wood, leaves: lg, items: [] });
    }
    // ring of trees plus smaller hedge trees between them (closes the gaps at ground level)
    for (let i = 0; i < 260; i++) {
      const hedge = i >= 95 && i < 150, scrub = i >= 150;   // trees, small trees, then low scrub
      const a = r() * Math.PI * 2, d = (scrub ? 3600 : hedge ? 3800 : 4000) + r() * (scrub ? 2400 : 3000);
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const s = hedge ? 0.35 + r() * 0.2 : 0.8 + r() * 0.45;
      // scrub: a squashed, wide crown sitting on the ground (bramble / hawthorn mass, ~3-5 m tall)
      const sc = scrub ? V(0.45 + r() * 0.3, 0.28 + r() * 0.1, 0.45 + r() * 0.3) : S(s);
      const y = baseHeight(x, z) - (scrub ? 120 : 4);
      templates[Math.floor(r() * templates.length)].items.push({ p: V(x, y, z), q: qY(r() * 6.28), s: sc });
    }
    for (const t of templates) {
      for (const [geo, mat] of [[t.wood, bark], [t.leaves, leafM]]) {
        const im = new THREE.InstancedMesh(geo, mat, t.items.length);
        t.items.forEach((it, i) => { m4.compose(it.p, it.q, it.s); im.setMatrixAt(i, m4); });
        im.castShadow = false; im.receiveShadow = true;
        im.computeBoundingSphere();
        this.scene.add(im);
      }
    }
  }

  twigs() {
    const bark = barkMaterial([0.2, 0.15, 0.1]);
    const geos = [];
    const add = (x, z, len, rad, yaw) => {
      const pts = [], rs = [];
      const n = Math.max(4, Math.round(len / 5));
      let px = x, pz = z, a = yaw;
      for (let i = 0; i <= n; i++) {
        const t = i / n, rr = rad * (1 - 0.4 * t);
        pts.push(V(px, baseHeight(px, pz) + rr * 0.8, pz)); rs.push(rr);
        a += (rng() - 0.5) * 0.25;
        px += Math.cos(a) * len / n; pz += Math.sin(a) * len / n;
      }
      geos.push(tube(pts, rs, 8, rng() * 10));
      for (let i = 0; i < pts.length - 1; i++) {
        const A = pts[i], B = pts[i + 1], ra = rs[i], rb = rs[i + 1];
        addCollider({
          x: (A.x + B.x) / 2, z: (A.z + B.z) / 2, r: A.distanceTo(B) / 2 + Math.max(ra, rb) + 1, kind: 'twig',
          height(qx, qz) {
            const dx = B.x - A.x, dz = B.z - A.z, L2 = dx * dx + dz * dz;
            const t = Math.min(1, Math.max(0, ((qx - A.x) * dx + (qz - A.z) * dz) / L2));
            const ex = A.x + dx * t - qx, ez = A.z + dz * t - qz, rr = ra + (rb - ra) * t;
            const d2 = ex * ex + ez * ez; if (d2 > rr * rr) return -Infinity;
            return A.y + (B.y - A.y) * t + Math.sqrt(rr * rr - d2);
          },
        });
      }
      if (len > 40 && rng() < 0.7) {             // side branch
        const k = Math.floor(n * R(0.3, 0.7)), P = pts[k];
        const sub = [], srs = [];
        let sa = yaw + (rng() < 0.5 ? 0.8 : -0.8), sx = P.x, sz = P.z;
        for (let i = 0; i <= 4; i++) { sub.push(V(sx, Math.max(baseHeight(sx, sz) + rs[k] * 0.4, P.y + i * 0.6), sz)); srs.push(rs[k] * 0.5 * (1 - i / 6)); sx += Math.cos(sa) * len * 0.08; sz += Math.sin(sa) * len * 0.08; sa += 0.1; }
        geos.push(tube(sub, srs, 6, rng() * 10));
      }
    };
    for (let i = 0; i < 70; i++) { const a = R(0, 6.28), d = R(150, 1300); add(OAK.x + Math.cos(a) * d, OAK.z + Math.sin(a) * d, R(15, 120), R(0.4, 2.6), R(0, 6.28)); }
    for (let i = 0; i < 50; i++) { const a = R(0, 6.28), d = R(40, 1500); add(SPAWN.x + Math.cos(a) * d, SPAWN.z + Math.sin(a) * d, R(10, 80), R(0.3, 1.6), R(0, 6.28)); }
    add(SPAWN.x + 25, SPAWN.z - 30, 95, 2.2, 0.4);   // hero twig near spawn
    const m = new THREE.Mesh(mergeGeometries(geos), bark);
    m.castShadow = m.receiveShadow = true;
    this.scene.add(m);
  }

  clover() {
    const mat = plantMat({ trans: 0.9, rough: 0.5, swayK: 0.05 });
    const items = [];
    for (let i = 0; i < 14000 && items.length < 7000; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.6) * 1500;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      if (N.n2(x * 0.008 + 3, z * 0.008) < 0.2 || grassDensity(x, z) < 0.05 || Math.hypot(x - POND.x, z - POND.z) < POND.r) continue;
      // clumped: each accepted point spawns a few neighbours
      const k = 1 + Math.floor(rng() * 4);
      for (let j = 0; j < k; j++) {
        const cx = x + R(-4, 4), cz = z + R(-4, 4), h = R(3, 9);
        items.push({ p: V(cx, baseHeight(cx, cz), cz), q: qY(R(0, 6.28), R(-0.15, 0.15), R(-0.15, 0.15)), s: V(R(0.9, 1.3), h, R(0.9, 1.3)) });
      }
    }
    clutter(scatter(this.scene, cloverGeometry(), mat, items, 400, true));
  }

  dandelions() {
    const dmat = plantMat({ trans: 0.7, rough: 0.55, swayK: 0.0006 });
    const fmat = capitulumMat(), cmat = fmat;
    const smat = plantMat({ trans: 0.6, rough: 0.45, double: false });
    const rosette = mergeGeometries(Array.from({ length: 9 }, (_, k) => { const l = dandelionLeaf(R(12, 22)); l.rotateY(k / 9 * Math.PI * 2 + rng() * 0.3); return strip(l); }));
    const headF = flowerHead(false), headC = flowerHead(true);
    const ritems = [], fitems = [], clitems = [], stalkGeos = [], aphidItems = [];
    const spots = [];
    for (let i = 0; i < 2000 && spots.length < 170; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.8) * 1300;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      if (Math.hypot(x - POND.x, z - POND.z) < POND.r * 1.1) continue;
      spots.push([x, z]);
    }
    spots.unshift([SPAWN.x + 14, SPAWN.z + 22]);   // one right by spawn
    spots.forEach(([x, z], idx) => {
      const y = baseHeight(x, z);
      ritems.push({ p: V(x, y + 0.1, z), q: qY(R(0, 6.28)), s: S(R(0.8, 1.2)) });
      const h = idx === 0 ? 34 : R(18, 40);
      const lean = V(R(-0.12, 0.12), 1, R(-0.12, 0.12)).normalize();
      const pts = [];
      for (let k = 0; k <= 10; k++) { const t = k / 10; pts.push(V(x + lean.x * h * t + Math.sin(t * 2) * lean.x * 3, y + lean.y * h * t, z + lean.z * h * t + Math.sin(t * 2) * lean.z * 3)); }
      const sg = tube(pts, pts.map((_, k) => 0.28 - k * 0.007), 7, 0, -1e4, false);
      colorize(sg, (v, c) => { const t = (v.y - y) / h; c.setRGB(0.24 - t * 0.04, 0.28 + t * 0.06, 0.1); });
      stalkGeos.push(strip(sg));
      const top = pts[pts.length - 1];
      const clock = idx !== 0 && rng() < 0.3;
      const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), lean);
      (clock ? clitems : fitems).push({ p: top.clone(), q, s: S(R(0.9, 1.15)) });
      stalks.push({ pts, r: 0.3, top, kind: 'dandelion', clock });
      if (!clock) foods.push({ p: top.clone().add(V(0, 0.8, 0)), kind: 'pollen', value: 22, alive: true, radius: 2.5 });
      if (rng() < 0.55 || idx === 0) {             // aphid colony
        const n = 6 + Math.floor(rng() * 14);
        for (let k = 0; k < n; k++) {
          const t = R(0.15, 0.6), pi = t * 10, i0 = Math.floor(pi);
          const P = pts[i0].clone().lerp(pts[Math.min(10, i0 + 1)], pi - i0);
          const ang = R(0, 6.28);
          const ap = P.add(V(Math.cos(ang), 0, Math.sin(ang)).multiplyScalar(0.36));
          const it = { p: ap, q: new THREE.Quaternion().setFromEuler(new THREE.Euler(R(-0.3, 0.3), -ang + Math.PI / 2, Math.PI / 2 * 0.9)), s: V(0.11, 0.08, 0.17).multiplyScalar(R(0.8, 1.3)) };
          aphidItems.push(it);
          foods.push({ p: ap, kind: 'aphid', value: 9, alive: true, item: it, radius: 0.9 });
        }
      }
    });
    scatter(this.scene, rosette, dmat, ritems, 500, true);
    scatter(this.scene, headF, fmat, fitems, 600, true);
    scatter(this.scene, headC, cmat, clitems, 600, false);
    const sm = new THREE.Mesh(mergeGeometries(stalkGeos), smat);
    sm.castShadow = sm.receiveShadow = true;
    this.scene.add(sm);
    // aphids: glossy, translucent green
    const am = new THREE.MeshSSSNodeMaterial({ roughness: 0.3 });
    am.colorNode = vec3(0.3, 0.55, 0.1);
    am.clearcoat = 0.7; am.clearcoatRoughness = 0.2;
    am.thicknessColorNode = vec3(0.5, 0.9, 0.2);
    am.thicknessScaleNode = float(4.0).mul(TRANSLUCENCY_DAY); am.thicknessPowerNode = float(2.0); am.thicknessDistortionNode = float(0.2);
    am.thicknessAmbientNode = float(0.05); am.thicknessAttenuationNode = float(0.9);
    this.aphidMeshes = clutter(scatter(this.scene, new THREE.SphereGeometry(1, 12, 8), am, aphidItems, 400, false));
  }

  ferns() {
    const mat = plantMat({ trans: 0.9, rough: 0.5, swayK: 0.0006 });
    const items = [];
    for (let i = 0; i < 110; i++) { const a = R(0, 6.28), d = R(250, 1100); const x = OAK.x + Math.cos(a) * d, z = OAK.z + Math.sin(a) * d; items.push({ p: V(x, baseHeight(x, z), z), q: qY(R(0, 6.28)), s: S(R(0.7, 1.4)) }); }
    scatter(this.scene, fernGeometry(), mat, items, 600, true);
  }

  litter() {
    const g = new THREE.PlaneGeometry(1, 1.35, 8, 10);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, x * x * 0.9 + Math.sin((y + 0.7) * 2.2) * 0.12); }
    g.rotateX(-Math.PI / 2); g.translate(0, 0.02, 0);
    g.computeVertexNormals();
    const items = [];
    for (let i = 0; i < 3600; i++) {
      const a = R(0, 6.28), d = 150 + Math.pow(rng(), 0.55) * 1300;
      const x = OAK.x + Math.cos(a) * d, z = OAK.z + Math.sin(a) * d, sc = R(7, 13);
      if (Math.hypot(x - SPAWN.x, z - SPAWN.z) < 35) continue;   // keep the spawn clearing open
      items.push({ p: V(x, baseHeight(x, z) + R(0, 0.6), z), q: qY(R(0, 6.28), R(-0.25, 0.25), R(-0.25, 0.25)), s: V(sc, sc * R(0.8, 1.5), sc) });
    }
    for (let i = 0; i < 300; i++) {
      const a = R(0, 6.28), d = R(0, 1600);
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d, sc = R(6, 12);
      if (d < 35) continue;
      items.push({ p: V(x, baseHeight(x, z) + R(0, 0.4), z), q: qY(R(0, 6.28), R(-0.2, 0.2), R(-0.2, 0.2)), s: S(sc) });
    }
    clutter(scatter(this.scene, g, litterMat(), items, 400, true));
  }

  acorns() {
    const nut = new THREE.SphereGeometry(1, 16, 12); nut.scale(0.75, 1.1, 0.75);
    colorize(nut, (v, c) => { const t = v.y; c.setRGB(0.42 + t * 0.08, 0.3 + t * 0.03, 0.12); });
    const cap = new THREE.SphereGeometry(0.85, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2); cap.translate(0, 0.45, 0);
    colorize(cap, (v, c) => c.setRGB(0.3, 0.24, 0.14));
    const acorn = mergeGeometries([strip(nut), strip(cap)]);
    acorn.rotateZ(Math.PI / 2);
    const m = plantMat({ rough: 0.4, double: false, detail: 8 });
    const items = [];
    for (let i = 0; i < 180; i++) {
      const a = R(0, 6.28), d = R(120, 1100);
      const x = OAK.x + Math.cos(a) * d, z = OAK.z + Math.sin(a) * d, sc = R(0.9, 1.2);
      const y = baseHeight(x, z) + 0.7 * sc;
      items.push({ p: V(x, y, z), q: qY(R(0, 6.28)), s: S(sc) });
      addCollider({ x, z, r: 1.4 * sc, kind: 'acorn', height(px, pz) { const d2 = ((px - x) ** 2 + (pz - z) ** 2) / (1.1 * sc) ** 2; return d2 >= 1 ? -Infinity : y + 0.75 * sc * Math.sqrt(1 - d2); } });
    }
    clutter(scatter(this.scene, acorn, m, items, 600, true));
  }

  seeds() {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.6 });
    m.colorNode = vec3(0.6, 0.47, 0.27).mul(n01(positionWorld.mul(12.0)).mul(0.3).add(0.8));
    const items = [];
    for (let i = 0; i < 900; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.7) * 1200;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      const it = { p: V(x, baseHeight(x, z) + 0.12, z), q: qY(R(0, 6.28), 0, 1.4), s: V(0.12, 0.38, 0.12) };
      items.push(it);
      foods.push({ p: it.p, kind: 'seed', value: 5, alive: true, item: it, radius: 0.8 });
    }
    clutter(scatter(this.scene, new THREE.SphereGeometry(1, 8, 6), m, items, 400, false));
  }
}
