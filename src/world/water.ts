// @ts-nocheck
// Pond water at insect scale: a 1.7 m pond is a lake to a ladybird.
// Planar reflection (mirrored scene render), refraction of the bed through the surface,
// depth-based absorption/scatter (green-brown pond water), capillary ripples and wind cat's-paws,
// sun glint, a bright meniscus at the shoreline, and drifting pollen on the surface film.
import * as THREE from 'three/webgpu';
import { QUALITY } from '../render/quality';
import {
  Fn, float, vec2, vec3, vec4, uniform, mix, smoothstep, clamp, normalize, dot, max, pow, exp, abs, length,
  positionWorld, cameraPosition, screenUV, reflector, viewportSharedTexture, viewportDepthTexture,
  perspectiveDepthToViewZ, cameraNear, cameraFar, positionView, mx_noise_float, mx_worley_noise_float, fract, sin,
} from 'three/tsl';
import { POND } from './world';
import { ENV } from './grass';
import { ATMOS, cloudLight } from '../render/atmos';

/** Height of the capillary/wind ripple field (cm) and its gradient by finite difference. */
const rippleH = (p: any, t: any) => {
  const w = ENV.wind;
  // wind-driven cat's-paws: patches where ripples are stronger, drifting downwind
  const gust = smoothstep(0.35, 0.8, mx_noise_float(vec3(p.mul(0.012).sub(w.mul(t.mul(0.4))), t.mul(0.05))).mul(0.5).add(0.5));
  const a = mx_noise_float(vec3(p.mul(0.35).sub(w.mul(t.mul(3.0))), t.mul(0.6)));            // ~3 cm capillary chop
  const b = mx_noise_float(vec3(p.mul(1.1).add(w.yx.mul(t.mul(4.0))), t.mul(1.3)).add(7.0));   // ~1 cm
  const c = mx_noise_float(vec3(p.mul(0.08).sub(w.mul(t.mul(1.2))), t.mul(0.2)).add(3.0));     // long low swell
  return a.mul(0.05).add(b.mul(0.015)).mul(gust.mul(0.85).add(0.15)).mul(ENV.windStrength.mul(0.7).add(0.3)).add(c.mul(0.06));
};

export class Water {
  mesh: THREE.Mesh;
  reflection: any;
  /** Objects hidden while the reflection renders (tiny ground clutter that would never be seen in it). */
  hideInReflection: THREE.Object3D[] = [];
  constructor(scene: THREE.Scene, private camera: THREE.Camera) {
    const R = POND.r * 1.35;
    const geo = new THREE.CircleGeometry(R, 96);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true });

    const refl = reflector({ resolutionScale: QUALITY.reflectionScale, bounces: false });
    this.reflection = refl;
    refl.target.rotateX(-Math.PI / 2);

    const t = ENV.time;
    const wp = positionWorld;
    const e = 0.05;
    const h0 = rippleH(wp.xz, t), hx = rippleH(wp.xz.add(vec2(e, 0)), t), hz = rippleH(wp.xz.add(vec2(0, e)), t);
    const N = normalize(vec3(h0.sub(hx).div(e), 1.0, h0.sub(hz).div(e)));
    const V = normalize(cameraPosition.sub(wp));
    const NdV = clamp(dot(N, V), 0.0, 1.0);
    const fres = float(0.02).add(float(0.98).mul(pow(float(1).sub(NdV), 5.0)));

    // water thickness along the view ray from the depth buffer -> absorption + soft shore
    // the scene pass uses a 32-bit float depth buffer (reversed depth); the copy target must match
    const depthCopy = new THREE.DepthTexture(1, 1); depthCopy.type = THREE.FloatType;
    const sceneZ = perspectiveDepthToViewZ(viewportDepthTexture(screenUV, null, depthCopy), cameraNear, cameraFar);
    const thick = max(positionView.z.sub(sceneZ), 0.0);          // view-space distance behind the surface (cm)
    const shore = smoothstep(0.0, 0.6, thick);
    const dist = length(positionView);
    const distort = N.xz.mul(clamp(thick.mul(0.06), 0.0, 1.0)).mul(clamp(float(60.0).div(dist), 0.02, 0.6)).mul(0.08);

    const refr = viewportSharedTexture(screenUV.add(distort)).rgb;
    const rUV = refl.uvNode.add(N.xz.mul(clamp(float(40.0).div(dist), 0.01, 0.3)).mul(0.35));
    const reflC = refl.sample(rUV).rgb;

    // pond water optics: red absorbed fastest, then blue -> green-brown; suspended matter scatters
    const absorb = vec3(0.16, 0.075, 0.11);
    const trans = exp(absorb.negate().mul(thick));
    const light = ATMOS.lightColor.mul(cloudLight(wp)).mul(0.08).add(vec3(0.02, 0.025, 0.03).mul(ATMOS.day.mul(0.9).add(0.1)));
    const scatter = vec3(0.09, 0.13, 0.07).mul(light).mul(float(1).sub(trans.g));
    const body = refr.mul(trans).add(scatter);

    // sun / moon glint on ripple facets
    const H = normalize(ATMOS.lightDir.add(V));
    const glint = pow(max(dot(N, H), 0.0), 900.0).mul(60.0).add(pow(max(dot(N, H), 0.0), 120.0).mul(0.6));
    const spec = ATMOS.lightColor.mul(glint).mul(cloudLight(wp)).mul(shore);

    // surface film: pollen and dust specks drifting with the wind; meniscus brightening at the shore
    const fp = wp.xz.sub(ENV.wind.mul(t.mul(1.5)));
    const speck = smoothstep(0.985, 1.0, float(1).sub(mx_worley_noise_float(fp.mul(0.9)))).mul(smoothstep(0.4, 0.7, mx_noise_float(fp.mul(0.02)).mul(0.5).add(0.5)));
    const meniscus = smoothstep(0.6, 0.05, thick).mul(smoothstep(0.0, 0.05, thick)).mul(0.25);

    let col: any = mix(body, reflC, fres);
    col = col.add(spec);
    col = mix(col, vec3(0.75, 0.66, 0.35).mul(light.mul(6.0)), speck.mul(0.8));
    col = col.add(reflC.mul(meniscus));
    m.colorNode = col;
    m.opacityNode = shore;
    m.fog = true;

    this.mesh = new THREE.Mesh(geo, m);
    this.mesh.position.set(POND.x, POND.y, POND.z);
    this.mesh.renderOrder = 10;
    this.mesh.add(refl.target);
    scene.add(this.mesh);

    // hide fine clutter while the mirrored view renders (pure cost, invisible in a rippled reflection)
    const prevB = scene.onBeforeRender, prevA = scene.onAfterRender;
    const hidden: THREE.Object3D[] = [];
    scene.onBeforeRender = (r, s, cam, rt) => {
      prevB?.call(scene, r, s, cam, rt);
      if (cam !== this.camera && (cam as any).isPerspectiveCamera && rt && (s.name || '').includes('Reflector')) {
        for (const o of this.hideInReflection) if (o.visible) { o.visible = false; hidden.push(o); }
        this.fixMirrorProjection(cam as THREE.PerspectiveCamera);
      }
    };
    scene.onAfterRender = (r, s, cam, rt) => {
      prevA?.call(scene, r, s, cam, rt);
      while (hidden.length) hidden.pop()!.visible = true;
    };
  }
  /**
   * three's ReflectorNode builds its oblique (water-plane) near clip for a standard depth buffer; this
   * renderer uses reversed depth, which made every mesh fall outside the clip range (reflection = sky only).
   * Rebuild it: reversed -> standard, mirror, oblique clip at the water plane, standard -> reversed.
   * (WebGPU clip z in [0,1]; reversed z = w - z, i.e. row2_rev = row3 - row2_std.)
   */
  private _pl = new THREE.Plane(); private _v = new THREE.Vector4(); private _q = new THREE.Vector4();
  fixMirrorProjection(vc: THREE.PerspectiveCamera) {
    const P = vc.projectionMatrix, e = P.elements;
    P.copy((this.camera as THREE.PerspectiveCamera).projectionMatrix);
    // to standard depth
    for (const c of [0, 1, 2, 3]) e[c * 4 + 2] = e[c * 4 + 3] - e[c * 4 + 2];
    // horizontal mirror of any view offset (matches ReflectorNode)
    e[8] *= -1; e[12] *= -1;
    // oblique near plane = water surface, in mirror-camera view space
    vc.updateMatrixWorld();
    this._pl.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), this.mesh.position).applyMatrix4(vc.matrixWorldInverse);
    const cp = this._v.set(this._pl.normal.x, this._pl.normal.y, this._pl.normal.z, this._pl.constant);
    const q = this._q.set(
      (Math.sign(cp.x) + e[8]) / e[0],
      (Math.sign(cp.y) + e[9]) / e[5],
      -1.0,
      (1.0 + e[10]) / e[14]);
    cp.multiplyScalar(1.0 / cp.dot(q));
    e[2] = cp.x; e[6] = cp.y; e[10] = cp.z; e[14] = cp.w;
    // back to reversed depth
    for (const c of [0, 1, 2, 3]) e[c * 4 + 2] = e[c * 4 + 3] - e[c * 4 + 2];
    vc.projectionMatrixInverse.copy(P).invert();
  }
  update() {
    // skip the reflection render when the pond is far away (it is then a few pixels of glint)
    const d = Math.hypot(this.camera.position.x - POND.x, this.camera.position.z - POND.z);
    this.mesh.visible = d < QUALITY.reflectionDist;
  }
}
