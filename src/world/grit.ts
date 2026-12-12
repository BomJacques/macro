import * as THREE from 'three/webgpu';
import { Fn, uniform, float, int, uint, vec2, vec3, ivec2, instanceIndex, normalLocal, positionLocal, hash, textureLoad, floor, sin, cos, mix, smoothstep, clamp, length, step, pow, varyingProperty, positionWorld } from 'three/tsl';
import { HF } from './heightfield';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { n01, gravelMask } from './terrain';

/*
 * Micro-detail: soil crumbs, quartz sand grains and grit, GPU-placed around the camera.
 * At 3 mm eye height these are boulders-in-miniature and sell the scale more than any texture.
 */
const sampleH = (x: any, z: any) => {
  const u = x.add(HF.half).div(HF.texel), v = z.add(HF.half).div(HF.texel);
  const iu = floor(u), iv = floor(v), fu = u.sub(iu), fv = v.sub(iv);
  const mx = float(HF.size - 1);
  const i0 = clamp(iu, 0, mx).toInt(), i1 = clamp(iu.add(1), 0, mx).toInt(), j0 = clamp(iv, 0, mx).toInt(), j1 = clamp(iv.add(1), 0, mx).toInt();
  const a = textureLoad(HF.tex!, ivec2(i0, j0)).xy, b = textureLoad(HF.tex!, ivec2(i1, j0)).xy;
  const d = textureLoad(HF.tex!, ivec2(i0, j1)).xy, e = textureLoad(HF.tex!, ivec2(i1, j1)).xy;
  return mix(mix(a, b, fu), mix(d, e, fu), fv);
};

export class Grit {
  mesh: THREE.Mesh; uCell = uniform(new THREE.Vector2()); uCam = uniform(new THREE.Vector2());
  sp = 0.3; S = 104;
  constructor(scene: THREE.Scene) {
    const S = this.S, sp = this.sp, H = S >> 1, R = H * sp;
    const ico = new THREE.IcosahedronGeometry(1, 1); ico.deleteAttribute('normal'); ico.deleteAttribute('uv');
    const base = mergeVertices(ico);
    // lumpy base shape
    const p = base.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); const k = 1 + 0.18 * Math.sin(x * 5.1 + y * 3.3) * Math.cos(z * 4.7); p.setXYZ(i, x * k, y * k, z * k); }
    base.computeVertexNormals();
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('normal', base.attributes.normal);
    g.instanceCount = S * S;

    const vKind = varyingProperty('vec3', 'vGrit');
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
    const { uCell, uCam } = this;
    mat.positionNode = Fn(() => {
      const i = int(instanceIndex);
      const cx: any = uCell.x.toInt().add(i.mod(S).sub(H)).toVar(), cz: any = uCell.y.toInt().add(i.div(S).sub(H)).toVar();
      const seed: any = uint(cx.add(32768)).add(uint(cz.add(32768)).mul(uint(65536))).add(uint(424242)).toVar();
      const r = (k: number) => hash(seed.add(uint(k * 1000003))).toVar();
      const r1 = r(1), r2 = r(2), r3 = r(3), r4 = r(4), r5 = r(5), r6 = r(6);
      const bx: any = float(cx).add(r1).mul(sp).toVar(), bz: any = float(cz).add(r2).mul(sp).toVar();
      const hd: any = sampleH(bx, bz).toVar();
      const dist = length(vec2(bx, bz).sub(uCam));
      const fade = float(1).sub(smoothstep(R * 0.7, R * 0.98, dist));
      // fewer grains under dense grass (thatch covers soil)
      const gv: any = gravelMask(vec2(bx, bz), hd.y).toVar();
      const keep = step(r3, mix(float(0.75).sub(hd.y.mul(0.35)), 0.97, gv));
      // on gravel the grains are pebbles: bigger, mostly stone and quartz
      const size: any = mix(pow(r4, 4.0).mul(0.24).add(0.025), pow(r4, 1.8).mul(0.75).add(0.12), gv).mul(fade).mul(keep).toVar();
      const yaw = r5.mul(6.283);
      const c = cos(yaw), s = sin(yaw);
      const lp = positionLocal.mul(vec3(1.0, r6.mul(0.4).add(0.45), r6.mul(0.4).add(0.8)));
      const rp = vec3(lp.x.mul(c).sub(lp.z.mul(s)), lp.y, lp.x.mul(s).add(lp.z.mul(c)));
      const n = normalLocal;
      normalLocal.assign(vec3(n.x.mul(c).sub(n.z.mul(s)), n.y, n.x.mul(s).add(n.z.mul(c))));
      vKind.assign(vec3(mix(r6, r6.mul(0.36).add(0.64), gv), r3, r4));
      return rp.mul(size).add(vec3(bx, hd.x.sub(size.mul(0.25)), bz));
    })();
    const kind = vKind.x;
    const quartz = step(0.9, kind), stone = step(0.64, kind).mul(float(1).sub(quartz));
    const soil = mix(vec3(0.07, 0.045, 0.03), vec3(0.2, 0.13, 0.08), vKind.z).mul(n01(positionWorld.mul(9.0)).mul(0.5).add(0.75));
    const grey = vec3(0.36, 0.31, 0.25).mul(vKind.y.mul(0.4).add(0.8));
    const qz = vec3(0.46, 0.41, 0.33);
    mat.colorNode = mix(mix(soil, grey, stone), qz, quartz);
    mat.roughnessNode = mix(0.95, 0.5, quartz);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.mesh.userData.clutter = true;
    scene.add(this.mesh);
  }
  update(cam: THREE.Vector3) {
    this.uCell.value.set(Math.floor(cam.x / this.sp), Math.floor(cam.z / this.sp));
    this.uCam.value.set(cam.x, cam.z);
  }
}
