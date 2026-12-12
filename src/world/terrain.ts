import * as THREE from 'three/webgpu';
import { QUALITY } from '../render/quality';
import {
  Fn, float, vec2, vec3, attribute, positionWorld, positionView, normalView, mix, smoothstep, clamp, normalize, cross, dot, abs, sign,
  fract, floor, length, step, mx_noise_float, mx_fractal_noise_float, mx_worley_noise_float, mx_worley_noise_vec2, uniform, pow, exp,
} from 'three/tsl';
import { baseHeight, grassDensity, moss, POND } from './world';
import { ATMOS, cloudLight } from '../render/atmos';
import { ENV } from './grass';

// TSL helper: perturb view normal from a procedural height via screen-space derivatives
export const bumpFromHeight = (h: any, k = 1) => {
  const sx = positionView.dFdx(), sy = positionView.dFdy();
  const bx = h.dFdx(), by = h.dFdy();
  const r1 = cross(sy, normalView), r2 = cross(normalView, sx);
  const det = dot(sx, r1);
  const grad = sign(det).mul(r1.mul(bx).add(r2.mul(by))).mul(k);
  return normalize(abs(det).mul(normalView).sub(grad));
};
export const n01 = (p: any) => mx_noise_float(p).mul(0.5).add(0.5);
export const fbm01 = (p: any, o = 4) => mx_fractal_noise_float(p, o).mul(0.5).add(0.5);
/** Gravel patches (shared by the ground shader and the grit scatter): where grass is thin, in 1-4 m patches. */
export const gravelMask = (wp: any, dens: any) => smoothstep(0.6, 0.7, fbm01(wp.mul(0.0075).add(17.0), 3)).mul(float(1).sub(smoothstep(0.15, 0.6, dens)));
/** Dry cracked mud patches on bare ground. */
export const mudMask = (wp: any, dens: any) => smoothstep(0.6, 0.69, fbm01(wp.mul(0.009).sub(31.0), 3)).mul(float(1).sub(smoothstep(0.1, 0.45, dens)));

function groundMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  const dens = attribute('aDens', 'float');
  const mossA = attribute('aMoss', 'float');
  const wp = positionWorld.xz;
  const n1 = fbm01(wp.mul(0.03), 4);
  const n2 = n01(wp.mul(0.9));
  const n3 = n01(wp.mul(4.5));
  // grit / crumbs
  const gc = floor(wp.mul(3.0));
  const gcell = fract(wp.mul(3.0)).sub(0.5);
  const crumb = float(1).sub(smoothstep(0.2, 0.42, length(gcell))).mul(step(0.5, n01(gc.mul(1.37))));
  // thatch strands (anisotropic noise)
  const ang = n01(wp.mul(0.05)).mul(6.283);
  const ca = ang.cos(), sa = ang.sin();
  const sp = vec2(wp.x.mul(ca).sub(wp.y.mul(sa)), wp.x.mul(sa).add(wp.y.mul(ca)));
  const strands = n01(sp.mul(vec2(0.35, 7.0))).mul(n01(sp.mul(vec2(0.2, 3.0)).add(11.0)));
  const thM = clamp(smoothstep(0.45, 0.75, fbm01(wp.mul(0.6), 3)).mul(dens.mul(0.8).add(0.2)), 0, 1);
  const mm = mossA.mul(smoothstep(0.42, 0.62, fbm01(wp.mul(0.07).add(5.0), 3)));
  // damp only on the pond banks (hollows elsewhere can dip below the water level without turning glossy)
  const nearP = float(1).sub(smoothstep(1.3, 1.7, length(wp.sub(vec2(POND.x, POND.z))).div(POND.r)));
  const wet = float(1).sub(smoothstep(POND.y, POND.y + 5.0, positionWorld.y)).mul(nearP);

  m.colorNode = Fn(() => {
    const soil = vec3(0.085, 0.052, 0.03), soilDry = vec3(0.24, 0.16, 0.09);
    const thatch = vec3(0.42, 0.32, 0.15), mossC = vec3(0.10, 0.20, 0.035), mossHi = vec3(0.22, 0.33, 0.06);
    let c: any = mix(soil, soilDry, smoothstep(0.38, 0.7, n1).mul(float(1).sub(dens.mul(0.6))));
    c = mix(c, thatch.mul(n2.mul(0.7).add(0.55)), thM);
    // moss cushions: soft large-scale variation plus fine frond stipple (no high-contrast blotches)
    // fine detail fades out with distance so it never aliases into a checker pattern
    const near = smoothstep(40.0, 6.0, length(positionView));
    const cush = fbm01(wp.mul(1.6), 3);                      // ~6 mm moss cushions
    const mossCol = mix(mossC, mossHi, cush.mul(0.55).add(fbm01(wp.mul(0.25), 2).mul(0.2))).mul(mix(1.0, n01(wp.mul(22.0)).mul(0.3).add(0.85), near));
    c = mix(c, mossCol, mm);
    // gravel: rounded stones of varied tone packed in a dark matrix
    const gv = gravelMask(wp, dens).mul(float(1).sub(mm));
    const peb = float(1).sub(clamp(mx_worley_noise_float(wp.mul(1.7)), 0, 1));
    const tone = n01(floor(wp.mul(1.7)).mul(1.37));
    const gravelCol = mix(vec3(0.12, 0.085, 0.055), mix(vec3(0.33, 0.28, 0.21), vec3(0.58, 0.5, 0.39), tone), smoothstep(0.25, 0.5, peb));
    c = mix(c, gravelCol, gv);
    // cracked dry mud: pale clay plates split by a meandering crack network
    const md = mudMask(wp, dens).mul(float(1).sub(gv)).mul(float(1).sub(mm));
    // polygonal plates: crack where the two nearest cell centres are equidistant (F2 - F1 ~ 0), plus finer secondary cracks
    const w1 = mx_worley_noise_vec2(wp.mul(0.32)), w2 = mx_worley_noise_vec2(wp.mul(1.1).add(7.0));
    const crack = smoothstep(0.06, 0.0, w1.y.sub(w1.x)).add(smoothstep(0.05, 0.0, w2.y.sub(w2.x)).mul(0.45));
    c = mix(c, mix(vec3(0.42, 0.3, 0.18).mul(n01(wp.mul(0.5)).mul(0.2).add(0.9)), vec3(0.06, 0.04, 0.03), clamp(crack, 0, 1)), md);
    // millimetre soil texture
    c = c.mul(mix(1.0, fbm01(wp.mul(9.0), 2).mul(0.3).add(0.85), near)).mul(mix(1.0, n01(wp.mul(37.0)).mul(0.14).add(0.93), near));
    // crevices between clods hold shadow and damp: darken them
    c = c.mul(mix(1.0, smoothstep(0.0, 0.35, float(1).sub(clamp(mx_worley_noise_float(wp.mul(2.4)), 0, 1))).mul(0.35).add(0.65), near.mul(float(1).sub(mm))));
    c = c.mul(float(1).sub(wet.mul(0.55)));
    return c;
  })();
  m.roughnessNode = mix(0.95, 0.25, wet);
  // caustics on the pond bed: the rippled surface focuses sunlight into a moving web of bright lines.
  // Two drifting cellular layers, multiplied, give the characteristic thin-bright-network look.
  const under = smoothstep(POND.y - 0.2, POND.y - 2.0, positionWorld.y).mul(nearP);
  const depthW = clamp(float(POND.y).sub(positionWorld.y), 0, 40);
  const ct = ENV.time;
  const cp = wp.mul(0.22);
  const c1 = mx_worley_noise_float(cp.add(vec2(ct.mul(0.13), ct.mul(0.07))));
  const c2 = mx_worley_noise_float(cp.mul(1.3).add(vec2(ct.mul(-0.09), ct.mul(0.11))).add(4.0));
  const caus = pow(float(1).sub(clamp(c1, 0, 1)), 6.0).add(pow(float(1).sub(clamp(c2, 0, 1)), 6.0)).mul(1.4);
  const sunUp = smoothstep(0.05, 0.3, ATMOS.sunDir.y);
  m.emissiveNode = m.colorNode.mul(caus).mul(under).mul(exp(depthW.mul(-0.08))).mul(ATMOS.lightColor).mul((cloudLight as any)(positionWorld)).mul(sunUp).mul(0.6);
  m.aoNode = mix(1.0, 0.32, dens).mul(mix(1.0, 0.8, mm));
  const nearB = smoothstep(40.0, 6.0, length(positionView));
  // soil: rounded crumbs/clods separated by creases (cellular), not smooth undulation (which reads as water ripples)
  const clod = float(1).sub(clamp(mx_worley_noise_float(wp.mul(2.4)), 0, 1));
  const crumbF = float(1).sub(clamp(mx_worley_noise_float(wp.mul(7.0).add(3.3)), 0, 1));
  const soilB = pow(clod, 1.6).mul(0.035).add(pow(crumbF, 2.0).mul(0.012).mul(nearB)).add(fbm01(wp.mul(0.35), 2).mul(0.06));
  // moss: tight rounded cushions with a fine frond stipple up close
  const cushion = float(1).sub(clamp(mx_worley_noise_float(wp.mul(1.7).add(9.1)), 0, 1));
  const mossB = pow(cushion, 0.5).mul(0.025).add(n01(wp.mul(22.0)).mul(0.02).mul(nearB));
  const gvB = gravelMask(wp, dens).mul(float(1).sub(mm));
  const pebB = float(1).sub(clamp(mx_worley_noise_float(wp.mul(1.7)), 0, 1));
  const mdB = mudMask(wp, dens).mul(float(1).sub(gvB)).mul(float(1).sub(mm));
  const wB = mx_worley_noise_vec2(wp.mul(0.32));
  const crackB = smoothstep(0.06, 0.0, wB.y.sub(wB.x));
  const hb = mix(mix(mix(soilB, mossB, mm).add(thM.mul(0.04)), pow(pebB, 1.5).mul(0.16), gvB), float(0.03).sub(crackB.mul(0.05)), mdB);
  m.normalNode = bumpFromHeight(hb, 0.6);
  return m;
}

const CH = 160;              // chunk size (cm)
const LODS = [80, 40, 20, 10, 5];
function lodFor(dChunks: number) { return dChunks < 1.6 ? 0 : dChunks < 3.2 ? 1 : dChunks < 6 ? 2 : dChunks < 10 ? 3 : 4; }

function* buildChunk(cx: number, cz: number, segs: number) {
  const step = CH / segs, x0 = cx * CH, z0 = cz * CH;
  const n = segs + 1;
  const vCount = n * n + 4 * n;           // grid + skirt
  const pos = new Float32Array(vCount * 3), nor = new Float32Array(vCount * 3), dens = new Float32Array(vCount), ms = new Float32Array(vCount);
  const H = new Float32Array((n + 2) * (n + 2));
  for (let j = -1; j <= n; j++) {
    for (let i = -1; i <= n; i++) H[(j + 1) * (n + 2) + i + 1] = baseHeight(x0 + i * step, z0 + j * step);
    if (segs >= 40 && j % 20 === 0) yield;
  }
  const h = (i: number, j: number) => H[(j + 1) * (n + 2) + i + 1];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = j * n + i, x = x0 + i * step, z = z0 + j * step;
      pos[v * 3] = x; pos[v * 3 + 1] = h(i, j); pos[v * 3 + 2] = z;
      const nx = h(i - 1, j) - h(i + 1, j), nz = h(i, j - 1) - h(i, j + 1), ny = 2 * step, l = Math.hypot(nx, ny, nz);
      nor[v * 3] = nx / l; nor[v * 3 + 1] = ny / l; nor[v * 3 + 2] = nz / l;
      dens[v] = grassDensity(x, z, h(i, j)); ms[v] = moss(x, z);
    }
    if (segs >= 40 && j % 20 === 0) yield;
  }
  // skirts
  const idx: number[] = [];
  for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) { const a = j * n + i, b = a + 1, c = a + n, d = c + 1; idx.push(a, c, b, b, c, d); }
  const edges = [
    Array.from({ length: n }, (_, i) => i),
    Array.from({ length: n }, (_, i) => segs * n + i).reverse(),
    Array.from({ length: n }, (_, j) => j * n).reverse(),
    Array.from({ length: n }, (_, j) => j * n + segs),
  ];
  let sv = n * n;
  for (const e of edges) {
    const start = sv;
    for (const v of e) {
      pos[sv * 3] = pos[v * 3]; pos[sv * 3 + 1] = pos[v * 3 + 1] - 3 - step * 0.2; pos[sv * 3 + 2] = pos[v * 3 + 2];
      nor[sv * 3] = nor[v * 3]; nor[sv * 3 + 1] = nor[v * 3 + 1]; nor[sv * 3 + 2] = nor[v * 3 + 2];
      dens[sv] = dens[v]; ms[sv] = ms[v]; sv++;
    }
    for (let k = 0; k < n - 1; k++) { const a = e[k], b = e[k + 1], c = start + k, d = start + k + 1; idx.push(a, b, c, b, d, c, a, c, b, b, c, d); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('aDens', new THREE.BufferAttribute(dens, 1));
  g.setAttribute('aMoss', new THREE.BufferAttribute(ms, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

export class Terrain {
  scene: THREE.Scene; mat: THREE.MeshStandardNodeMaterial;
  chunks = new Map<string, { mesh: THREE.Mesh; lod: number }>();
  job: { key: string; lod: number; cx: number; cz: number; it: Generator<any, THREE.BufferGeometry> } | null = null;
  radius = QUALITY.terrainRadius;
  far: THREE.Mesh;
  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.mat = groundMaterial();
    // distant ground beyond streamed chunks
    const fg = new THREE.PlaneGeometry(60000, 60000, 240, 240); fg.rotateX(-Math.PI / 2);
    const p = fg.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), r = Math.hypot(x, z); p.setY(i, baseHeight(x, z) - 10 - 400 * (1 - Math.min(1, Math.max(0, (r - 1800) / 900)))); }
    fg.computeVertexNormals();
    fg.setAttribute('aDens', new THREE.BufferAttribute(new Float32Array(p.count).fill(0.7), 1));
    fg.setAttribute('aMoss', new THREE.BufferAttribute(new Float32Array(p.count).fill(0.2), 1));
    this.far = new THREE.Mesh(fg, this.mat); this.far.receiveShadow = true;
    scene.add(this.far);
  }
  // synchronous warm-up around spawn
  prime(x: number, z: number) {
    for (let k = 0; k < 400; k++) { if (!this.update(x, z, 1e9)) break; }
  }
  update(px: number, pz: number, budgetMs = 4) {
    const t0 = performance.now();
    const pcx = Math.floor(px / CH), pcz = Math.floor(pz / CH);
    const fx = px / CH - 0.5, fz = pz / CH - 0.5;
    let worked = false;
    while (performance.now() - t0 < budgetMs) {
      if (this.job) {
        const r = this.job.it.next();
        worked = true;
        if (r.done) {
          const { key, lod } = this.job;
          const old = this.chunks.get(key);
          if (old) { this.scene.remove(old.mesh); old.mesh.geometry.dispose(); }
          const mesh = new THREE.Mesh(r.value, this.mat); mesh.receiveShadow = true; mesh.castShadow = lod <= 1;
          this.scene.add(mesh);
          this.chunks.set(key, { mesh, lod });
          this.job = null;
        }
        continue;
      }
      // find the most important missing/wrong-LOD chunk
      let best: any = null;
      for (let j = -this.radius; j <= this.radius; j++) for (let i = -this.radius; i <= this.radius; i++) {
        const cx = pcx + i, cz = pcz + j;
        const d = Math.hypot(cx - fx, cz - fz);
        if (d > this.radius) continue;
        const lod = lodFor(d);
        const key = cx + ',' + cz;
        const c = this.chunks.get(key);
        if (c && c.lod === lod) continue;
        const prio = d - (c ? 0 : 100);
        if (!best || prio < best.prio) best = { cx, cz, lod, key, prio };
      }
      if (!best) break;
      this.job = { key: best.key, lod: best.lod, cx: best.cx, cz: best.cz, it: buildChunk(best.cx, best.cz, LODS[best.lod]) };
    }
    // unload far chunks
    for (const [k, c] of this.chunks) {
      const [cx, cz] = k.split(',').map(Number);
      if (Math.hypot(cx - fx, cz - fz) > this.radius + 1.5) { this.scene.remove(c.mesh); c.mesh.geometry.dispose(); this.chunks.delete(k); }
    }
    return worked;
  }
}
