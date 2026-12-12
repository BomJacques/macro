import * as THREE from 'three';
import { patchMaterial, patchDepth, U } from './shaderlib.js';
import { mulberry32, hashInt, smoothstep } from './noise.js';
import { N, baseHeight, grassDensity, nearPond, moss } from './world.js';

export const CS = 40;            // chunk size (cm)
const STRIDE = 11;               // x y z h w yaw theta cv dead phase stiff

// ---- blade shape (shared by GLSL and JS so climbing matches rendering) ----
const BLADE_GLSL = /* glsl */`
attribute vec3 aPos; attribute vec4 aP1; attribute vec4 aP2;
varying vec2 vBlade; varying vec3 vGCol; varying float vDead;
void bladeFrame(float t, out vec3 P, out vec3 T, out vec3 Sd){
  float h = aP1.x, yaw = aP1.z, th = aP1.w, ph = aP2.z, stiff = aP2.w, dead = aP2.y;
  vec2 fwd = vec2(cos(yaw), sin(yaw));
  vec2 wd = normalize(uWind + 1e-5);
  float wave = 0.5 + 0.5*sin(dot(aPos.xz, wd)*0.011 - uTime*1.5 + sin(aPos.x*0.0031)*2.0 + cos(aPos.z*0.0027)*2.0);
  float gust = wave*wave;
  float flutter = sin(uTime*(4.0+ph*0.6) + ph*10.0)*0.07 + sin(uTime*7.3 + ph*23.0)*0.03;
  float wa = uWindStrength*(0.12 + gust*0.55 + flutter)*(1.0-dead*0.85)*(0.6+0.4*(1.0-stiff));
  vec3 D = vec3(fwd.x*sin(th), cos(th), fwd.y*sin(th)) + vec3(uWind.x, 0.0, uWind.y)*wa;
  vec2 toP = aPos.xz - uPlayer.xz; float dp = length(toP);
  if(dp < 2.6 && uPlayer.y < aPos.y + h*0.9 && uPlayer.y > aPos.y - 1.0){ D.xz += normalize(toP+1e-4)*(1.0-dp/2.6)*0.9; }
  D = normalize(D);
  vec3 P1 = vec3(0.0, stiff*h, 0.0);
  vec3 P2 = P1 + (1.0-stiff)*h*D;
  float it = 1.0-t;
  P = aPos + 2.0*it*t*P1 + t*t*P2;
  T = normalize(2.0*it*P1 + 2.0*t*(P2-P1) + vec3(0.0,1e-4,0.0));
  vec3 S = normalize(vec3(-fwd.y, 0.0, fwd.x));
  float tw = (fract(ph*3.7)-0.5)*1.4*t;
  vec3 B = cross(T, S);
  Sd = normalize(S*cos(tw) + B*sin(tw));
}
void grassBlade(out vec3 P, out vec3 Nn){
  float t = position.y, side = position.x;
  vec3 C, T, S; bladeFrame(t, C, T, S);
  float w = aP1.y;
  float width = w * (t < 0.72 ? 1.0 - t*0.22 : (1.0-t)/0.28*0.84) * (0.75 + 0.25*smoothstep(0.0,0.08,t));
  vec3 F = normalize(cross(S, T));
  P = C + S*side*width - F*abs(side)*width*0.45;
  Nn = normalize(F + S*side*1.1);
  vBlade = vec2(side, t);
  float cv = aP2.x; float dead = aP2.y; vDead = dead;
  vec3 young = vec3(0.22,0.42,0.05), mature = vec3(0.10,0.26,0.035), tipc = vec3(0.45,0.42,0.16), deadc = vec3(0.40,0.31,0.16);
  vec3 c = mix(mature, young, cv);
  c = mix(c, tipc, smoothstep(0.6,1.0,t)*smoothstep(0.55,1.0,cv)*0.6);
  c = mix(c, deadc*(0.75+0.5*fract(cv*7.3)), dead);
  vGCol = c;
}
`;

function bladeGeometry(segs) {
  const g = new THREE.InstancedBufferGeometry();
  const pos = [], idx = [];
  for (let k = 0; k <= segs; k++) {
    const t = Math.pow(k / segs, 0.85);
    pos.push(-0.5, t, 0, 0.5, t, 0);
  }
  for (let k = 0; k < segs; k++) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
  g.setIndex(idx);
  return g;
}

function makeGrassMaterial() {
  const vertex = {
    head: BLADE_GLSL,
    normal: `vec3 objectNormal; { vec3 pp; grassBlade(pp, objectNormal); }`,
    position: `vec3 transformed; { vec3 nn; grassBlade(transformed, nn); }`,
  };
  const m = new THREE.MeshStandardMaterial({ roughness: 0.48, metalness: 0, side: THREE.DoubleSide });
  patchMaterial(m, {
    key: 'grass', vertex, translucency: 0.85, transTint: 'vec3(1.15,1.25,0.42)',
    frag: {
      head: `varying vec2 vBlade; varying vec3 vGCol; varying float vDead;`,
      color: `
        float s = vBlade.x, t = vBlade.y;
        float rib = 1.0 - smoothstep(0.0, 0.07, abs(s));
        float veins = 0.5 + 0.5*sin(s*55.0);
        vec3 c = vGCol * (0.9 + rib*0.25 + veins*0.08);
        c *= 0.85 + 0.3*vnoise(vec2(s*4.0, t*60.0 + vWorldPos.x));
        // dew speckles near tip
        diffuseColor.rgb = c;
        float gAO = mix(0.18, 1.0, smoothstep(0.0, 0.45, t));
      `,
      rough: `roughnessFactor = mix(0.42, 0.85, vDead);`,
    },
    ao: 'gAO',
  });
  const depth = patchDepth({ key: 'grass', vertex: { head: BLADE_GLSL, position: vertex.position } });
  return { m, depth };
}

// JS replica of bladeFrame (without player push) for climbing.
const _D = new THREE.Vector3(), _P1 = new THREE.Vector3(), _P2 = new THREE.Vector3();
export function bladePoint(arr, o, t, out, outT) {
  const x = arr[o], y = arr[o + 1], z = arr[o + 2], h = arr[o + 3], yaw = arr[o + 5], th = arr[o + 6];
  const dead = arr[o + 8], ph = arr[o + 9], stiff = arr[o + 10];
  const time = U.uTime.value, W = U.uWind.value, ws = U.uWindStrength.value;
  const fx = Math.cos(yaw), fz = Math.sin(yaw);
  const wl = Math.hypot(W.x, W.y) + 1e-5;
  const wave = 0.5 + 0.5 * Math.sin((x * W.x + z * W.y) / wl * 0.011 - time * 1.5 + Math.sin(x * 0.0031) * 2 + Math.cos(z * 0.0027) * 2);
  const gust = wave * wave;
  const flutter = Math.sin(time * (4 + ph * 0.6) + ph * 10) * 0.07 + Math.sin(time * 7.3 + ph * 23) * 0.03;
  const wa = ws * (0.12 + gust * 0.55 + flutter) * (1 - dead * 0.85) * (0.6 + 0.4 * (1 - stiff));
  _D.set(fx * Math.sin(th) + W.x * wa, Math.cos(th), fz * Math.sin(th) + W.y * wa).normalize();
  _P1.set(0, stiff * h, 0);
  _P2.copy(_P1).addScaledVector(_D, (1 - stiff) * h);
  const it = 1 - t;
  out.set(x + _P1.x * 2 * it * t + _P2.x * t * t, y + _P1.y * 2 * it * t + _P2.y * t * t, z + _P1.z * 2 * it * t + _P2.z * t * t);
  if (outT) outT.set(2 * it * _P1.x + 2 * t * (_P2.x - _P1.x), 2 * it * _P1.y + 2 * t * (_P2.y - _P1.y), 2 * it * _P1.z + 2 * t * (_P2.z - _P1.z)).normalize();
  return out;
}

// ---- pebbles / crumbs ----
function pebbleGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = 1 + N.n3(v.x * 1.3, v.y * 1.3, v.z * 1.3) * 0.25 + N.n3(v.x * 3.1, v.y * 3.1, v.z * 3.1) * 0.08;
    v.multiplyScalar(n); v.y *= 0.62;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

export class Grass {
  constructor(scene, quality) {
    this.scene = scene;
    this.chunks = new Map();
    this.hi = bladeGeometry(7); this.lo = bladeGeometry(3);
    const { m, depth } = makeGrassMaterial();
    this.mat = m; this.depthMat = depth;
    this.pebGeo = pebbleGeometry();
    this.pebMat = patchMaterial(new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.0 }), { key: 'peb' });
    this.setQuality(quality);
  }
  setQuality(q) {
    this.radius = q.grassRadius; this.hiDist = q.grassHi; this.density = q.grassDensity; this.shadowDist = q.shadowCasters;
    for (const c of this.chunks.values()) this._dispose(c);
    this.chunks.clear();
  }
  _gen(cx, cz) {
    const rng = mulberry32(hashInt(cx, cz, 7));
    const x0 = cx * CS, z0 = cz * CS;
    const data = [];
    const dens = this.density;
    const push = (x, z, h, w, yaw, th, cv, dead, ph, stiff, y) => data.push(x, y ?? baseHeight(x, z), z, h, w, yaw, th, cv, dead, ph, stiff);
    // tussocks
    const tufts = Math.round(64 * dens);
    for (let k = 0; k < tufts; k++) {
      const tx = x0 + rng() * CS, tz = z0 + rng() * CS;
      const d = grassDensity(tx, tz);
      if (rng() > d) continue;
      const np = nearPond(tx, tz);
      const reed = np > 0.9 && np < 1.45 ? 1 : 0;
      let tuftH = 16 + 34 * (0.5 + 0.5 * N.n2(tx * 0.01, tz * 0.01)) + rng() * 10;
      let wMul = 1;
      if (reed) { tuftH *= 1.9; wMul = 1.7; }
      const nb = Math.round((10 + rng() * 26 * d) * (0.6 + 0.4 * dens));
      const rad = 0.7 + rng() * 1.8;
      const ty = baseHeight(tx, tz);
      for (let b = 0; b < nb; b++) {
        const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * rad;
        const bx = tx + Math.cos(a) * rr, bz = tz + Math.sin(a) * rr;
        const edge = rr / rad;
        const deadSkirt = edge > 0.7 && rng() < 0.45;
        const dead = deadSkirt ? 0.7 + rng() * 0.3 : (rng() < 0.1 ? 0.5 + rng() * 0.4 : rng() * 0.12);
        const h = tuftH * (0.4 + rng() * 0.7) * (deadSkirt ? 0.55 : 1);
        const th = 0.12 + edge * 0.55 + rng() * 0.5 + (deadSkirt ? 0.7 : 0);
        push(bx, bz, h, (0.26 + rng() * 0.26) * wMul, a + (rng() - 0.5) * 0.9, th, rng(), dead, rng() * 6.283, 0.25 + rng() * 0.3, ty + (rng() - 0.5) * 0.2);
      }
    }
    // scattered single blades + clover-ish young shoots
    const singles = Math.round(420 * dens);
    for (let k = 0; k < singles; k++) {
      const x = x0 + rng() * CS, z = z0 + rng() * CS;
      const d = grassDensity(x, z);
      if (rng() > d * 0.85) continue;
      const h = 6 + rng() * 26 * (0.4 + d);
      push(x, z, h, 0.22 + rng() * 0.24, rng() * 6.283, 0.15 + rng() * 0.9, rng(), rng() < 0.15 ? 0.6 + rng() * 0.4 : rng() * 0.1, rng() * 6.283, 0.2 + rng() * 0.35);
    }
    // thatch: dead blades lying on the soil
    const thatch = Math.round(260 * dens);
    for (let k = 0; k < thatch; k++) {
      const x = x0 + rng() * CS, z = z0 + rng() * CS;
      const d = grassDensity(x, z);
      if (rng() > 0.15 + d * 0.8) continue;
      push(x, z, 5 + rng() * 16, 0.25 + rng() * 0.22, rng() * 6.283, 1.45 + rng() * 0.2, rng(), 0.85 + rng() * 0.15, rng() * 6.283, 0.02 + rng() * 0.04, baseHeight(x, z) + 0.05 + rng() * 0.3);
    }
    const arr = new Float32Array(data);
    const n = arr.length / STRIDE;
    const aPos = new Float32Array(n * 3), aP1 = new Float32Array(n * 4), aP2 = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE;
      aPos[i * 3] = arr[o]; aPos[i * 3 + 1] = arr[o + 1]; aPos[i * 3 + 2] = arr[o + 2];
      aP1[i * 4] = arr[o + 3]; aP1[i * 4 + 1] = arr[o + 4]; aP1[i * 4 + 2] = arr[o + 5]; aP1[i * 4 + 3] = arr[o + 6];
      aP2[i * 4] = arr[o + 7]; aP2[i * 4 + 1] = arr[o + 8]; aP2[i * 4 + 2] = arr[o + 9]; aP2[i * 4 + 3] = arr[o + 10];
    }
    const attrs = {
      aPos: new THREE.InstancedBufferAttribute(aPos, 3),
      aP1: new THREE.InstancedBufferAttribute(aP1, 4),
      aP2: new THREE.InstancedBufferAttribute(aP2, 4),
    };
    const mkGeo = (base) => {
      const g = new THREE.InstancedBufferGeometry();
      g.index = base.index; g.attributes.position = base.attributes.position; g.attributes.normal = base.attributes.normal;
      for (const k in attrs) g.setAttribute(k, attrs[k]);
      g.instanceCount = n;
      const cy = baseHeight(x0 + CS / 2, z0 + CS / 2);
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(x0 + CS / 2, cy + 20, z0 + CS / 2), CS * 0.72 + 60);
      return g;
    };
    const gHi = mkGeo(this.hi), gLo = mkGeo(this.lo);
    const mesh = new THREE.Mesh(gLo, this.mat);
    mesh.customDepthMaterial = this.depthMat;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    // pebbles and soil crumbs
    const pc = Math.round(70 + rng() * 60);
    const peb = new THREE.InstancedMesh(this.pebGeo, this.pebMat, pc);
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3(), col = new THREE.Color();
    for (let k = 0; k < pc; k++) {
      const x = x0 + rng() * CS, z = z0 + rng() * CS;
      const big = rng() < 0.12;
      const sc = big ? 0.5 + rng() * 1.6 : 0.06 + rng() * 0.32;
      const crumb = !big && rng() < 0.6;
      p.set(x, baseHeight(x, z) + sc * 0.1, z);
      e.set((rng() - 0.5) * 0.6, rng() * 6.28, (rng() - 0.5) * 0.6); q.setFromEuler(e);
      s.set(sc * (0.7 + rng() * 0.6), sc * (0.6 + rng() * 0.6), sc * (0.7 + rng() * 0.6));
      mtx.compose(p, q, s); peb.setMatrixAt(k, mtx);
      if (crumb) col.setRGB(0.07 + rng() * 0.04, 0.05 + rng() * 0.03, 0.035 + rng() * 0.02);
      else { const g = 0.25 + rng() * 0.35; col.setRGB(g * (1 + rng() * 0.15), g * 0.95, g * (0.85 + rng() * 0.1)); }
      peb.setColorAt(k, col);
    }
    peb.receiveShadow = true; peb.castShadow = false;
    peb.computeBoundingSphere();
    this.scene.add(peb);
    return { cx, cz, arr, n, mesh, gHi, gLo, peb, cxw: x0 + CS / 2, czw: z0 + CS / 2 };
  }
  _dispose(c) {
    this.scene.remove(c.mesh); this.scene.remove(c.peb);
    c.gHi.dispose(); c.gLo.dispose(); c.peb.dispose();
  }
  update(px, pz) {
    const R = this.radius, cr = Math.ceil(R / CS);
    const pcx = Math.floor(px / CS), pcz = Math.floor(pz / CS);
    const want = [];
    for (let j = -cr; j <= cr; j++) for (let i = -cr; i <= cr; i++) {
      const cx = pcx + i, cz = pcz + j;
      const dx = (cx + 0.5) * CS - px, dz = (cz + 0.5) * CS - pz;
      const d = Math.hypot(dx, dz);
      if (d < R + CS * 0.5) want.push([cx, cz, d]);
    }
    want.sort((a, b) => a[2] - b[2]);
    const keep = new Set();
    let gens = 0;
    for (const [cx, cz] of want) {
      const k = cx + ',' + cz; keep.add(k);
      if (!this.chunks.has(k) && gens < 3) { this.chunks.set(k, this._gen(cx, cz)); gens++; }
    }
    for (const [k, c] of this.chunks) if (!keep.has(k)) { this._dispose(c); this.chunks.delete(k); }
    for (const c of this.chunks.values()) {
      const d = Math.hypot(c.cxw - px, c.czw - pz);
      const g = d < this.hiDist ? c.gHi : c.gLo;
      if (c.mesh.geometry !== g) c.mesh.geometry = g;
      c.mesh.castShadow = d < this.shadowDist;
      c.peb.visible = d < 120;
    }
  }
  // Find nearest blade surface point to p within maxD. Returns {arr,o,t,d}
  nearestBlade(p, maxD, minH = 3) {
    const out = new THREE.Vector3();
    let best = null;
    const pcx = Math.floor(p.x / CS), pcz = Math.floor(p.z / CS);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = this.chunks.get((pcx + i) + ',' + (pcz + j));
      if (!c) continue;
      const arr = c.arr;
      for (let b = 0; b < c.n; b++) {
        const o = b * STRIDE;
        const h = arr[o + 3];
        if (h < minH || arr[o + 6] > 1.35) continue;
        const dx = arr[o] - p.x, dz = arr[o + 2] - p.z;
        if (dx * dx + dz * dz > (h + maxD) * (h + maxD)) continue;
        if (p.y < arr[o + 1] - maxD || p.y > arr[o + 1] + h + maxD) continue;
        for (let s = 0; s <= 12; s++) {
          const t = s / 12;
          bladePoint(arr, o, t, out);
          const d = out.distanceTo(p);
          if (d < maxD && (!best || d < best.d)) best = { arr, o, t, d, h };
        }
      }
    }
    return best;
  }
}
export { STRIDE };
