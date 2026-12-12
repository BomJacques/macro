// @ts-nocheck
// Ground features: ant-nest entrances (a crater of excavated crumbs around a dark shaft) and molehills.
// Each is a polar mesh draped over the terrain; all of them merge into one draw, plus one instanced draw of crumbs.
import * as THREE from 'three/webgpu';
import { attribute, vec3, mix, smoothstep, positionWorld, float, mx_worley_noise_float, clamp, pow } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FEATURES, baseHeight, addCollider, colliders, reindexFeatures, N } from './world';
import { bumpFromHeight, n01, fbm01 } from './terrain';
import { mulberry32 } from '../core/noise';

const LIFT = 0.08;   // keep clear of the 2 cm terrain grid's linear interpolation

/** Height of a feature's surface above the local terrain, at radius rho (no noise; shared with the collider). */
function profile(f, rho) {
  if (f.kind === 'molehill') { const u = rho / f.r; return u >= 1 ? 0 : f.h * Math.pow(1 - u * u, 0.9); }
  const rim = f.hole * 2.6;
  if (rho < f.hole) return 0.05;
  if (rho < rim) { const u = (rho - f.hole) / (rim - f.hole); return 0.05 + (f.h - 0.05) * Math.sin(u * Math.PI / 2); }
  const u = (rho - rim) / (f.r - rim); return u >= 1 ? 0 : f.h * Math.pow(1 - u, 1.6);
}

function featureGeometry(f) {
  const ant = f.kind === 'anthole';
  const segA = ant ? 28 : 56;
  const rings = ant
    ? [0, f.hole * 0.5, f.hole * 0.98, f.hole * 1.02, f.hole * 1.25, f.hole * 1.6, f.hole * 2.1, f.hole * 2.6, f.hole * 3.3, ...Array.from({ length: 6 }, (_, i) => f.hole * 3.3 + (f.r - f.hole * 3.3) * (i + 1) / 6), f.r * 1.08]
    : [...Array.from({ length: 22 }, (_, i) => f.r * (i / 22) ** 0.8 * 1.0), f.r, f.r * 1.06];
  const pos = [], shade = [], idx = [];
  const y0 = baseHeight(f.x, f.z);
  for (let ri = 0; ri < rings.length; ri++) {
    const rho = rings[ri];
    for (let a = 0; a < segA; a++) {
      const th = (a / segA) * Math.PI * 2;
      const wob = 1 + (ant && rho <= f.hole * 2.6 ? 0 : rho > 0 ? N.n2(Math.cos(th) * 2 + f.x, Math.sin(th) * 2 + f.z) * 0.12 : 0);
      const rr = rho * wob;
      const x = f.x + Math.cos(th) * rr, z = f.z + Math.sin(th) * rr;
      let y = baseHeight(x, z) + LIFT;
      if (ri === rings.length - 1) y -= 0.6;                                  // skirt tucks under the terrain
      else {
        y += profile(f, rho);
        // lumpy, crumbly surface
        const lump = N.n2(x * (ant ? 1.3 : 0.25), z * (ant ? 1.3 : 0.25)) * (ant ? 0.12 : 1.4) + N.n2(x * 0.8 + 9, z * 0.8) * (ant ? 0 : 0.5);
        if (!(ant && rho < f.hole)) y += lump * Math.min(1, profile(f, rho) / Math.max(0.3, f.h * 0.3));
      }
      pos.push(x, Math.max(y, y0 - 3), z);
      // shade: 0 inside the shaft, rising up the inner wall, 1 outside; molehills get 0.85 (fresh, damp soil)
      const s = ant ? (rho < f.hole * 1.01 ? 0 : 0.35 + 0.65 * smooth(f.hole, f.hole * 2.4, rho) - 0.3 * (1 - smooth(f.hole, f.hole * 1.35, rho))) : 0.85;
      shade.push(s);
    }
  }
  for (let ri = 0; ri < rings.length - 1; ri++) for (let a = 0; a < segA; a++) {
    const a1 = (a + 1) % segA, i0 = ri * segA + a, i1 = ri * segA + a1, j0 = (ri + 1) * segA + a, j1 = (ri + 1) * segA + a1;
    idx.push(i0, i1, j0, i1, j1, j0);   // counter-clockwise seen from above
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aShade', new THREE.Float32BufferAttribute(shade, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class GroundFeatures {
  mesh: THREE.Mesh; crumbs: THREE.InstancedMesh;
  constructor(scene: THREE.Scene) {
    // step aside from rocks and trunks placed earlier (a molehill under a boulder helps nobody)
    const solid = colliders.filter(c => c.kind === 'rock' || c.kind === 'trunk' || c.kind === 'pebble');
    for (const f of FEATURES) {
      for (let k = 0; k < 16; k++) {
        const hit = solid.find(c => Math.hypot(c.x - f.x, c.z - f.z) < (c.footR || c.blockR || c.r) + f.r * 1.1);
        if (!hit) break;
        const a = Math.atan2(f.z - hit.z, f.x - hit.x) + k * 0.4;
        f.x = hit.x + Math.cos(a) * ((hit.footR || hit.blockR || hit.r) + f.r * 1.2); f.z = hit.z + Math.sin(a) * ((hit.footR || hit.blockR || hit.r) + f.r * 1.2);
      }
    }
    reindexFeatures();
    const geos = FEATURES.map(featureGeometry);
    const g = mergeGeometries(geos, false);
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.97 });
    const shade = attribute('aShade', 'float');
    const wp = positionWorld.xz;
    const crumbN = float(1).sub(clamp(mx_worley_noise_float(wp.mul(5.0)), 0, 1));
    // excavated sub-soil is paler and sandier than the topsoil; the shaft falls off to black
    const soil = mix(vec3(0.16, 0.11, 0.07), vec3(0.3, 0.22, 0.14), fbm01(wp.mul(0.6), 2)).mul(n01(wp.mul(14.0)).mul(0.3).add(0.8));
    m.colorNode = soil.mul(pow(shade, 1.6)).mul(mix(0.7, 1.0, crumbN));
    m.normalNode = bumpFromHeight(pow(crumbN, 1.5).mul(0.05), 0.8);
    m.aoNode = mix(0.15, 1.0, shade);
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    scene.add(this.mesh);

    // loose crumbs strewn on the ant craters: the pellets the workers carried up
    const rng = mulberry32(5150);
    const ants = FEATURES.filter(f => f.kind === 'anthole');
    const per = 26, cg = new THREE.IcosahedronGeometry(1, 1);
    this.crumbs = new THREE.InstancedMesh(cg, m, ants.length * per);
    const crumbShade = new Float32Array(ants.length * per).fill(0.95);
    cg.setAttribute('aShade', new THREE.InstancedBufferAttribute(crumbShade, 1));
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
    let k = 0;
    for (const f of ants) for (let i = 0; i < per; i++) {
      const a = rng() * 6.283, rho = f.hole * 1.4 + (f.r - f.hole * 1.4) * Math.pow(rng(), 1.4);
      p.set(f.x + Math.cos(a) * rho, 0, f.z + Math.sin(a) * rho);
      p.y = baseHeight(p.x, p.z) + LIFT + profile(f, rho);
      const sz = 0.08 + rng() * 0.17;
      s.set(sz, sz * (0.6 + rng() * 0.4), sz * (0.8 + rng() * 0.4));
      q.setFromEuler(e.set(rng() * 6, rng() * 6, rng() * 6));
      m4.compose(p, q, s); this.crumbs.setMatrixAt(k++, m4);
    }
    this.crumbs.castShadow = true; this.crumbs.receiveShadow = true;
    this.crumbs.userData.clutter = true;
    scene.add(this.crumbs);

    // walkable: the bug climbs the crater rim and can drop into the shaft mouth
    for (const f of FEATURES) {
      addCollider({ x: f.x, z: f.z, r: f.r, kind: f.kind, height(px, pz) {
        const rho = Math.hypot(px - f.x, pz - f.z); if (rho >= f.r) return -Infinity;
        return baseHeight(px, pz) + LIFT + profile(f, rho);
      } });
    }
  }
}
