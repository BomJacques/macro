import * as THREE from 'three/webgpu';
import { Fn, vec3, mix, smoothstep, clamp, float, positionWorld, normalWorld, attribute, abs, step, length, positionView } from 'three/tsl';
import { mulberry32 } from '../core/noise';
import { N, baseHeight, addCollider, SPAWN, POND } from './world';
import { bumpFromHeight, n01, fbm01 } from './terrain';

const rng = mulberry32(4242);
const R = (a: number, b: number) => a + (b - a) * rng();

function rockShape(x: number, y: number, z: number, seed: number) {
  return 1 + 0.2 * N.n3(x * 1.1 + seed, y * 1.1, z * 1.1) + 0.07 * N.n3(x * 3 + seed, y * 3, z * 3) + 0.025 * N.n3(x * 8 + seed, y * 8, z * 8);
}

export function rockMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.82, metalness: 0 });
  const wp = positionWorld;
  const tint = attribute('aTint', 'vec3');
  const spk = n01(wp.mul(3.5));
  const spk2 = smoothstep(0.66, 0.78, n01(wp.mul(9.0))).mul(smoothstep(37.0, 18.0, length(positionView)).mul(0.6).add(0.4));
  const crack = float(1).sub(smoothstep(0.0, 0.02, abs(fbm01(wp.mul(0.05), 3).sub(0.5)))).mul(0.3);
  // band-limit: fade each noise octave out once its features shrink below ~2 px (else it aliases into speckle)
  const dist = length(positionView);
  const af = (f: number) => smoothstep(1 / (f * 0.008), 0.4 / (f * 0.008), dist);
  const grain = mix(0.5, n01(wp.mul(28.0)), af(28)); const grain2 = mix(0.5, n01(wp.mul(70.0)), af(70));
  const mica = smoothstep(0.84, 0.92, n01(wp.mul(45.0))).mul(af(45));
  const up = clamp(normalWorld.y, 0, 1);
  const lichY = smoothstep(0.64, 0.7, fbm01(wp.mul(0.5).add(3.0), 3)).mul(up);
  const lichO = smoothstep(0.7, 0.74, fbm01(wp.mul(0.9).add(9.0), 3));
  const mossM = smoothstep(0.5, 0.72, fbm01(wp.mul(0.1), 3)).mul(smoothstep(0.35, 0.95, up));
  m.colorNode = Fn(() => {
    let c: any = tint.mul(fbm01(wp.mul(0.15), 3).mul(0.5).add(0.75));
    c = mix(c, vec3(0.85, 0.83, 0.78), spk2.mul(0.45));
    c = c.mul(spk.mul(0.25).add(0.85)).mul(grain.mul(0.35).add(0.8)).mul(grain2.mul(0.2).add(0.9)).mul(float(1).sub(crack.mul(0.5)));
    c = mix(c, vec3(0.06, 0.055, 0.05), smoothstep(0.78, 0.9, grain2).mul(0.22).mul(af(70)));
    c = mix(c, vec3(0.55, 0.58, 0.32), lichY.mul(0.85));
    c = mix(c, vec3(0.5, 0.3, 0.1), lichO.mul(0.55));
    c = mix(c, vec3(0.08, 0.17, 0.03).mul(n01(wp.mul(6.0)).mul(0.6).add(0.7)), mossM);
    return c;
  })();
  m.roughnessNode = mix(mix(0.85, 0.6, spk2), 0.2, mica);
  m.metalnessNode = mica.mul(0.6);
  m.normalNode = bumpFromHeight(spk.mul(0.15).add(grain.mul(0.05)).sub(crack.mul(0.4)).add(n01(wp.mul(20.0)).mul(0.05).mul(af(20))).add(mossM.mul(n01(wp.mul(12.0))).mul(0.3)), 1.2);
  return m;
}

export class Rocks {
  mat = rockMaterial();
  constructor(private scene: THREE.Scene) {
    const tints = [[0.3, 0.28, 0.25], [0.36, 0.31, 0.25], [0.26, 0.26, 0.27], [0.38, 0.33, 0.27]];
    this.rock(SPAWN.x - 70, SPAWN.z + 95, 48, 38, 40, 3.3, tints[0]);   // hero boulder
    const spots = [[150, -60, 18], [-180, -120, 26], [90, 220, 12], [-300, 120, 20], [600, 120, 34], [-700, -300, 40], [350, -560, 22], [-120, 520, 16], [900, -200, 30], [-950, 700, 45], [1300, 300, 28], [-1300, -100, 36]];
    spots.forEach(([x, z, r], i) => this.rock(SPAWN.x + x, SPAWN.z + z, r, r * R(0.55, 0.85), r * R(0.75, 1.1), i * 7.1, tints[i % 4]));
    for (let i = 0; i < 9; i++) {
      const a = R(0, 6.28), d = POND.r * R(0.95, 1.25), r = R(4, 12);
      this.rock(POND.x + Math.cos(a) * d, POND.z + Math.sin(a) * d, r, r * 0.6, r * 0.9, 50 + i, tints[i % 4]);
    }
    this.pebbles();
  }
  rock(x: number, z: number, rx: number, ry: number, rz: number, seed: number, tint: number[]) {
    const g = new THREE.IcosahedronGeometry(1, rx > 15 ? 6 : 4);
    const p = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).normalize();
      const s = rockShape(v.x, v.y, v.z, seed);
      p.setXYZ(i, v.x * s * rx, v.y * s * ry, v.z * s * rz);
    }
    g.computeVertexNormals();
    g.setAttribute('aTint', new THREE.BufferAttribute(new Float32Array(p.count * 3).map((_, i) => tint[i % 3]), 3));
    const cy = baseHeight(x, z) - ry * 0.35;
    const mesh = new THREE.Mesh(g, this.mat);
    mesh.position.set(x, cy, z);
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    addCollider({
      x, z, r: Math.max(rx, rz) * 1.35, kind: 'rock', noGrass: true, footR: Math.max(rx, rz),
      height(px: number, pz: number) {
        const lx = (px - x) / rx, lz = (pz - z) / rz;
        let y = 0.6;
        for (let k = 0; k < 5; k++) {
          const l = Math.hypot(lx, y, lz);
          const r = rockShape(lx / l, y / l, lz / l, seed);
          const q = r * r - lx * lx - lz * lz;
          if (q <= 0) return -Infinity;
          y = Math.sqrt(q);
        }
        return cy + y * ry;
      },
    });
  }
  pebbles() {
    const g = new THREE.IcosahedronGeometry(1, 3);
    const p = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); v.multiplyScalar(1 + N.n3(v.x * 1.5, v.y * 1.5, v.z * 1.5) * 0.12); p.setXYZ(i, v.x, v.y, v.z); }
    g.computeVertexNormals();
    const n = 900;
    const tints = new Float32Array(n * 3);
    g.setAttribute('aTint', new THREE.InstancedBufferAttribute(tints, 3));
    const im = new THREE.InstancedMesh(g, this.mat, n);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const a = R(0, 6.28), d = Math.pow(rng(), 0.7) * 1400;
      const x = SPAWN.x + Math.cos(a) * d, z = SPAWN.z + Math.sin(a) * d;
      const sr = R(0.6, 3.2) * (rng() < 0.1 ? 1.8 : 1);
      const rx = sr * R(0.8, 1.2), ry = sr * R(0.45, 0.7), rz = sr * R(0.8, 1.2);
      const cy = baseHeight(x, z) - ry * 0.25, yaw = R(0, 6.28);
      e.set(0, yaw, 0); q.setFromEuler(e); s.set(rx, ry, rz); pos.set(x, cy, z);
      m4.compose(pos, q, s); im.setMatrixAt(i, m4);
      // natural gravel: mostly brown/ochre and grey-brown at soil-like albedo; an occasional pale quartz
      const quartz = rng() < 0.08;
      const c = quartz ? R(0.42, 0.55) : R(0.14, 0.32);
      const warm = quartz ? R(0.98, 1.03) : R(1.02, 1.25);
      tints[i * 3] = c * warm; tints[i * 3 + 1] = c; tints[i * 3 + 2] = c * (quartz ? R(0.92, 1.0) : R(0.72, 0.92));
      const cs = Math.cos(-yaw), sn = Math.sin(-yaw);
      addCollider({
        x, z, r: Math.max(rx, rz) * 1.05, kind: 'pebble', noGrass: sr > 2, footR: Math.max(rx, rz),
        height(px: number, pz: number) {
          const dx = px - x, dz = pz - z;
          const lx = (dx * cs - dz * sn) / rx, lz = (dx * sn + dz * cs) / rz;
          const qq = 1 - lx * lx - lz * lz; if (qq <= 0) return -Infinity;
          return cy + ry * Math.sqrt(qq);
        },
      });
    }
    im.castShadow = im.receiveShadow = true;
    im.computeBoundingSphere();
    im.userData.clutter = true;
    this.scene.add(im);
  }
}
