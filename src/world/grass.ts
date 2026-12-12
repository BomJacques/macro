import * as THREE from 'three/webgpu';
import { TRANSLUCENCY_DAY } from '../render/atmos';
import {
  Fn, uniform, float, int, uint, vec2, vec3, ivec2, instanceIndex, normalLocal, positionLocal, hash, textureLoad,
  floor, sin, cos, mix, smoothstep, clamp, normalize, cross, length, abs, pow, step, fract, dot, select, varyingProperty,
} from 'three/tsl';
import { bumpFromHeight } from './terrain';
import { HF, sampleHF } from './heightfield';
import { pcg } from '../core/noise';

// Shared environment uniforms (wind, time, player push)
export const ENV = {
  time: uniform(0),
  wind: uniform(new THREE.Vector2(0.8, 0.35)),
  windStrength: uniform(0.6),
  player: uniform(new THREE.Vector3()),
  /** Main camera position (shadow passes must not use cameraPosition for view-dependent LOD). */
  eye: uniform(new THREE.Vector3()),
};

/*
 * GPU-driven grass. Each band is ONE instanced draw with no per-instance buffers:
 * the vertex shader turns instanceIndex into a world cell around the camera, hashes it (PCG),
 * reads height + density from the heightfield, and builds a curved, tapered, wind-blown blade.
 * The CPU reproduces the exact same maths for climbing.
 */
export interface Band { name: string; sp: number; S: number; segs: number; seed: number; rIn: number; rOut: number; shadow: boolean; wMul: number; }
export const BANDS: Band[] = [
  { name: 'near', sp: 0.42, S: 440, segs: 5, seed: 0, rIn: 0, rOut: 92, shadow: true, wMul: 1.0 },
  { name: 'mid', sp: 1.1, S: 440, segs: 4, seed: 7777777, rIn: 79, rOut: 240, shadow: false, wMul: 1.5 },
  { name: 'far', sp: 2.8, S: 340, segs: 2, seed: 15555555, rIn: 205, rOut: 470, shadow: false, wMul: 2.6 },
];
const K = 1000003;

// ---------- TSL helpers ----------
const sampleHD = (x: any, z: any) => {
  const u = x.add(HF.half).div(HF.texel), v = z.add(HF.half).div(HF.texel);
  const iu = floor(u), iv = floor(v);
  const fu = u.sub(iu), fv = v.sub(iv);
  const mx = float(HF.size - 1);
  const i0 = clamp(iu, 0, mx).toInt(), i1 = clamp(iu.add(1), 0, mx).toInt();
  const j0 = clamp(iv, 0, mx).toInt(), j1 = clamp(iv.add(1), 0, mx).toInt();
  const a = textureLoad(HF.tex!, ivec2(i0, j0)), b = textureLoad(HF.tex!, ivec2(i1, j0));
  const d = textureLoad(HF.tex!, ivec2(i0, j1)), e = textureLoad(HF.tex!, ivec2(i1, j1));
  return mix(mix(a, b, fu), mix(d, e, fu), fv);
};

function bladeGeometry(segs: number) {
  const g = new THREE.InstancedBufferGeometry();
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  for (let k = 0; k <= segs; k++) { const t = Math.pow(k / segs, 0.85); pos.push(-0.5, t, 0, 0.5, t, 0); nor.push(0, 0, 1, 0, 0, 1); }
  for (let k = 0; k < segs; k++) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

function makeBand(band: Band) {
  const uCell = uniform(new THREE.Vector2());
  const uCam = uniform(new THREE.Vector2());
  const vCol = varyingProperty('vec3', 'vGrassCol');
  const vT = varyingProperty('vec2', 'vGrassST');
  const vDead = varyingProperty('float', 'vGrassDead');

  const mat = new THREE.MeshSSSNodeMaterial({ side: THREE.DoubleSide, roughness: 0.46, metalness: 0 });

  mat.positionNode = Fn(() => {
    const S: any = band.S, H = S >> 1;
    const i: any = int(instanceIndex);
    const cx: any = uCell.x.toInt().add(i.mod(S).sub(H)).toVar();
    const cz: any = uCell.y.toInt().add(i.div(S).sub(H)).toVar();
    const seed: any = uint(cx.add(32768)).add(uint(cz.add(32768)).mul(uint(65536))).add(uint(band.seed)).toVar();
    const r: any = (k: number) => hash(seed.add(uint(k * K))).toVar();
    const r1: any = r(1), r2 = r(2), r3 = r(3), r4 = r(4), r5 = r(5), r6 = r(6), r7 = r(7), r8 = r(8), r9 = r(9), r10 = r(10), r11 = r(11);
    const bx: any = float(cx).add(r1).mul(band.sp).toVar();
    const bz: any = float(cz).add(r2).mul(band.sp).toVar();
    const hd: any = sampleHD(bx, bz).toVar();
    const dist: any = length(vec2(bx, bz).sub(uCam));
    let fade: any = float(1).sub(smoothstep(band.rOut * 0.86, band.rOut, dist));
    if (band.rIn > 0) fade = fade.mul(smoothstep(band.rIn, band.rIn * 1.16, dist));
    const keep: any = step(r3, hd.y.mul(fade));
    const thatch: any = step(0.94, r5);
    const deadS: any = step(0.85, r5).mul(float(1).sub(thatch));
    const dead: any = thatch.add(deadS.mul(0.6).add(r10.mul(0.4).mul(deadS))).toVar();
    // blade types: broad (wide, shorter, arching), fine (hair-thin, tall), ordinary; plus rare tall stragglers.
    // The patch field shifts the mix: lush patches carry broad, tall grass; poor ground a fine short sward.
    const patch: any = hd.z, tus: any = hd.w;
    const r12: any = r(12), r13 = r(13);
    const broad: any = step(r12, mix(0.06, 0.3, patch)).mul(float(1).sub(thatch));
    const fine: any = step(mix(0.55, 0.88, patch), r12).mul(float(1).sub(thatch));
    const tall: any = step(0.965, r13).mul(float(1).sub(thatch));
    const hMul: any = mix(0.5, 1.6, patch).mul(mix(0.6, 1.25, tus)).mul(mix(1, 0.7, broad)).mul(mix(1, 1.15, fine)).mul(mix(1, 1.55, tall));
    const h: any = mix(5, 48, pow(hd.y, 0.6)).mul(r4.mul(0.8).add(0.45)).mul(hMul).mul(mix(1, 0.5, thatch)).mul(keep).toVar();
    const w: any = r6.mul(r6).mul(0.28).add(0.16).mul(mix(1.15, 0.85, patch)).mul(mix(1, 2.3, broad)).mul(mix(1, 0.42, fine)).mul(mix(1, 0.8, tall)).mul(mix(1, 0.7, thatch)).mul(band.wMul).toVar();
    const yaw: any = r7.mul(6.2831853).toVar();
    const th: any = mix(r8.mul(r8).mul(1.25).add(0.1).add(broad.mul(0.35)).mul(mix(1, 0.4, tall)), r8.mul(0.3).add(1.7), thatch).toVar();
    const stiff: any = mix(r9.mul(0.3).add(0.3).add(tall.mul(0.25)), 0.12, thatch).toVar();
    const ph: any = r11.mul(6.2831853).toVar();
    const by: any = hd.x.sub(0.25).add(thatch.mul(0.15)).toVar();

    // wind
    const t: any = positionLocal.y, side = positionLocal.x;
    const fwd: any = vec2(cos(yaw), sin(yaw)).toVar();
    const W: any = ENV.wind, T = ENV.time;
    const wd: any = normalize(W.add(1e-5));
    const wave: any = sin(dot(vec2(bx, bz), wd).mul(0.011).sub(T.mul(1.5)).add(sin(bx.mul(0.0031)).mul(2)).add(cos(bz.mul(0.0027)).mul(2))).mul(0.5).add(0.5);
    const flutter: any = sin(T.mul(ph.mul(0.6).add(4)).add(ph.mul(10))).mul(0.07).add(sin(T.mul(7.3).add(ph.mul(23))).mul(0.03));
    const wa: any = (ENV.windStrength as any).mul(wave.mul(wave).mul(0.55).add(0.12).add(flutter)).mul(float(1).sub(dead.mul(0.85))).mul(float(1).sub(stiff).mul(0.4).add(0.6));
    const D: any = vec3(fwd.x.mul(sin(th)).add(W.x.mul(wa)), cos(th), fwd.y.mul(sin(th)).add(W.y.mul(wa))).toVar();
    // player pushes blades aside
    const P: any = ENV.player;
    const toP: any = vec2(bx, bz).sub(P.xz);
    const dp: any = length(toP);
    const push: any = float(1).sub(smoothstep(0.0, 2.6, dp)).mul(step(P.y, by.add(h.mul(0.9)))).mul(step(by.sub(1.0), P.y));
    const pv: any = normalize(toP.add(1e-4)).mul(push).mul(0.9);
    D.addAssign(vec3(pv.x, 0, pv.y));
    const Dn: any = normalize(D);
    const P1: any = vec3(0, stiff.mul(h), 0);
    const P2: any = P1.add(Dn.mul(float(1).sub(stiff).mul(h)));
    const it: any = float(1).sub(t);
    const C: any = vec3(bx, by, bz).add(P1.mul(it.mul(t).mul(2))).add(P2.mul(t.mul(t)));
    const Tg: any = normalize(P1.mul(it.mul(2)).add(P2.sub(P1).mul(t.mul(2))).add(vec3(0, 1e-4, 0))).toVar();
    const S0: any = normalize(vec3(fwd.y.negate(), 0, fwd.x));
    const tw: any = fract(ph.mul(3.7)).sub(0.5).mul(1.4).mul(t);
    const Bv: any = cross(Tg, S0);
    const Sd: any = normalize(S0.mul(cos(tw)).add(Bv.mul(sin(tw)))).toVar();
    const width: any = w.mul(select(t.lessThan(0.72), float(1).sub(t.mul(0.22)), float(1).sub(t).div(0.28).mul(0.84)));
    const F: any = normalize(cross(Sd, Tg)).toVar();
    const pos: any = C.add(Sd.mul(side).mul(width)).sub(F.mul(abs(side)).mul(width).mul(0.45));
    normalLocal.assign(normalize(F.add(Sd.mul(side).mul(1.1))));
    // colour
    const young: any = vec3(0.2, 0.34, 0.07), mature = vec3(0.1, 0.21, 0.045), tipc = vec3(0.45, 0.42, 0.16), deadc = vec3(0.40, 0.31, 0.16);
    let c: any = mix(mature, young, r10).mul(mix(vec3(1.08, 1.04, 0.85), vec3(0.92, 1.0, 1.0), patch));
    c = mix(c, c.mul(vec3(0.85, 0.95, 1.05)), broad);
    c = mix(c, c.mul(vec3(1.15, 1.08, 0.8)), fine);
    c = mix(c, tipc, smoothstep(0.6, 1.0, t).mul(smoothstep(0.55, 1.0, r10)).mul(0.6));
    c = mix(c, deadc.mul(fract(r10.mul(7.3)).mul(0.5).add(0.75)), dead);
    vCol.assign(c);
    vT.assign(vec2(side, t));
    vDead.assign(dead);
    return pos;
  })();

  const s = vT.x, tt = vT.y;
  const rib = float(1).sub(smoothstep(0.0, 0.06, abs(s)));
  const veins = sin(s.mul(48)).mul(0.5).add(0.5);
  const edge = smoothstep(0.38, 0.5, abs(s));
  const striae = sin(s.mul(23.0).add(sin(tt.mul(9.0)).mul(0.6))).mul(0.5).add(0.5);
  const blotch = sin(tt.mul(17.0).add(vCol.x.mul(90.0))).mul(sin(tt.mul(7.0).add(vCol.y.mul(60.0)))).mul(0.5).add(0.5);
  // macro venation: ~12 parallel veins, faded by screen-space frequency so it can never moire
  const vf = s.mul(75.0);
  const vFade = float(1).sub(smoothstep(0.25, 0.6, vf.fwidth()));
  const fineV = pow(abs(sin(vf)), 4.0);
  const macro = mix(1.0, fineV.mul(0.14).add(0.92), vFade);
  mat.colorNode = vCol.mul(rib.mul(0.3).add(0.82).add(veins.mul(0.04)).add(edge.mul(0.12))).mul(striae.mul(0.25).add(0.85)).mul(blotch.mul(0.3).add(0.8)).mul(macro);
  mat.normalNode = bumpFromHeight(fineV.mul(0.003).mul(vFade).add(rib.mul(0.006)), 1.0);
  mat.specularIntensity = 0.45;   // waxy cuticle, but not a sky mirror at grazing angles
  mat.roughnessNode = mix(0.42, 0.85, vDead);
  mat.aoNode = mix(0.16, 1.0, smoothstep(0.0, 0.45, tt));
  mat.thicknessColorNode = mix(vec3(0.13, 0.34, 0.045), vec3(0.55, 0.36, 0.08), vDead).mul(veins.mul(0.1).add(0.9));
  mat.thicknessDistortionNode = float(0.35);
  mat.thicknessAmbientNode = float(0.0);
  mat.thicknessAttenuationNode = float(0.9);
  mat.thicknessPowerNode = float(2.5);
  mat.thicknessScaleNode = float(1.6).mul(TRANSLUCENCY_DAY);    // backlit glow; higher goes neon under Neutral tone mapping

  const geo = bladeGeometry(band.segs);
  geo.instanceCount = band.S * band.S;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = band.shadow;
  mesh.receiveShadow = true;
  return { mesh, uCell, uCam, band };
}

export class Grass {
  bands: ReturnType<typeof makeBand>[];
  constructor(scene: THREE.Scene, quality: { grassScale: number; grassShadows: boolean }) {
    this.bands = BANDS.map(b => {
      const S = Math.round(b.S * quality.grassScale / 2) * 2;
      return makeBand({ ...b, S, sp: b.sp * (b.S / S), shadow: b.shadow && quality.grassShadows });
    });
    for (const b of this.bands) scene.add(b.mesh);
  }
  get bladeCount() { return this.bands.reduce((a, b) => a + b.band.S * b.band.S, 0); }
  update(cam: THREE.Vector3) {
    (ENV.eye.value as THREE.Vector3).copy(cam);
    for (const b of this.bands) {
      b.uCell.value.set(Math.floor(cam.x / b.band.sp), Math.floor(cam.z / b.band.sp));
      b.uCam.value.set(cam.x, cam.z);
    }
  }
  // ---------- CPU replica ----------
  static blade(cx: number, cz: number, band: Band, out: any = {}) {
    const seed = ((cx + 32768) + Math.imul(cz + 32768, 65536) + band.seed) >>> 0;
    const r = (k: number) => pcg((seed + k * K) >>> 0);
    const r1 = r(1), r2 = r(2), r3 = r(3), r4 = r(4), r5 = r(5), r6 = r(6), r7 = r(7), r8 = r(8), r9 = r(9), r10 = r(10), r11 = r(11);
    const bx = (cx + r1) * band.sp, bz = (cz + r2) * band.sp;
    const hd = sampleHF(bx, bz);
    out.ok = r3 <= hd[1];
    const thatch = r5 >= 0.94 ? 1 : 0;
    const deadS = r5 >= 0.85 && !thatch ? 1 : 0;
    out.dead = thatch + deadS * 0.6 + r10 * 0.4 * deadS;
    const patch = hd[2], tus = hd[3], r12 = r(12), r13 = r(13), lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const broad = !thatch && r12 <= lerp(0.06, 0.3, patch) ? 1 : 0;
    const fine = !thatch && r12 >= lerp(0.55, 0.88, patch) ? 1 : 0;
    const tall = !thatch && r13 >= 0.965 ? 1 : 0;
    const hMul = lerp(0.5, 1.6, patch) * lerp(0.6, 1.25, tus) * (broad ? 0.7 : 1) * (fine ? 1.15 : 1) * (tall ? 1.55 : 1);
    out.h = (5 + 43 * Math.pow(hd[1], 0.6)) * (0.45 + 0.8 * r4) * hMul * (thatch ? 0.5 : 1);
    out.w = (0.16 + 0.28 * r6 * r6) * lerp(1.15, 0.85, patch) * (broad ? 2.3 : 1) * (fine ? 0.42 : 1) * (tall ? 0.8 : 1) * (thatch ? 0.7 : 1) * band.wMul;
    out.yaw = r7 * 6.2831853;
    out.th = thatch ? 1.7 + r8 * 0.3 : (0.1 + r8 * r8 * 1.25 + broad * 0.35) * (tall ? 0.4 : 1);
    out.stiff = thatch ? 0.12 : 0.3 + r9 * 0.3 + tall * 0.25;
    out.ph = r11 * 6.2831853;
    out.x = bx; out.z = bz; out.y = hd[0] - 0.25 + thatch * 0.15;
    out.thatch = thatch;
    return out;
  }
  static point(b: any, t: number, out: THREE.Vector3, outT?: THREE.Vector3) {
    const time = ENV.time.value as number, W = ENV.wind.value as THREE.Vector2, ws = ENV.windStrength.value as number;
    const fx = Math.cos(b.yaw), fz = Math.sin(b.yaw);
    const wl = Math.hypot(W.x, W.y) + 1e-5;
    const wave = 0.5 + 0.5 * Math.sin((b.x * W.x + b.z * W.y) / wl * 0.011 - time * 1.5 + Math.sin(b.x * 0.0031) * 2 + Math.cos(b.z * 0.0027) * 2);
    const flutter = Math.sin(time * (4 + b.ph * 0.6) + b.ph * 10) * 0.07 + Math.sin(time * 7.3 + b.ph * 23) * 0.03;
    const wa = ws * (0.12 + wave * wave * 0.55 + flutter) * (1 - b.dead * 0.85) * (0.6 + 0.4 * (1 - b.stiff));
    let dx = fx * Math.sin(b.th) + W.x * wa, dy = Math.cos(b.th), dz = fz * Math.sin(b.th) + W.y * wa;
    const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
    const p1y = b.stiff * b.h, k = (1 - b.stiff) * b.h;
    const p2x = dx * k, p2y = p1y + dy * k, p2z = dz * k;
    const it = 1 - t;
    out.set(b.x + p2x * t * t, b.y + p1y * 2 * it * t + p2y * t * t, b.z + p2z * t * t);
    if (outT) outT.set(2 * t * p2x, 2 * it * p1y + 2 * t * (p2y - p1y), 2 * t * p2z).normalize();
    return out;
  }
  // nearest climbable blade to p (near band only)
  nearest(p: THREE.Vector3, maxD: number, reach = 3) {
    const band = this.bands[0].band;
    const c0x = Math.floor(p.x / band.sp), c0z = Math.floor(p.z / band.sp);
    const R = Math.ceil(reach / band.sp);
    const tmp = new THREE.Vector3();
    let best: any = null;
    const b: any = {};
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) {
      Grass.blade(c0x + i, c0z + j, band, b);
      if (!b.ok || b.thatch || b.h < 4) continue;
      if (p.y < b.y - maxD || p.y > b.y + b.h + maxD) continue;
      for (let s = 0; s <= 14; s++) {
        const t = s / 14;
        Grass.point(b, t, tmp);
        const d = tmp.distanceTo(p);
        if (d < maxD && (!best || d < best.d)) best = { b: { ...b }, t, d };
      }
    }
    return best;
  }
}
