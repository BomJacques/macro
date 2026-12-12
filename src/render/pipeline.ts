// @ts-nocheck  (TSL node typings are incomplete)
import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, normalView, vec2, vec3, vec4, float, mix, pow, uniform, texture, uv, Fn,
  perspectiveDepthToViewZ, clamp, dot, max, smoothstep, length,
  renderOutput, fract, sin, screenCoordinate, time, luminance, log, exp, rtt, Loop, int, min,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { ATMOS } from './atmos';
import { QUALITY } from './quality';

/**
 * Post-processing chain (HDR until the output transform):
 *   scene (4x MSAA, MRT colour + normals)
 *   -> GTAO contact occlusion
 *   -> macro depth of field, autofocused on what the view centre looks at
 *   -> bloom
 *   -> tone mapping (renderer's Neutral) -> colour grade, vignette, grain (display space)
 */
export class Pipeline {
  rp: THREE.RenderPipeline;
  scenePass: any; aoPass: any; dofPass: any; bloomPass: any;
  aoStrength = uniform(0.9);
  aoCurve = uniform(2.3);
  /** Blur strength multiplier: 1 = macro lens; 0 disables. */
  dofStrength = uniform(1.0);
  /** Manual focus override in cm (0 = autofocus). */
  manualFocus = uniform(0);
  /** Optional per-frame focus override (e.g. third person keeps the player's bug sharp); return 0 for autofocus. */
  focusTarget: (() => number) | null = null;
  /** Smoothed autofocus distance (cm), ping-ponged through two 1x1 float targets. */
  private focusRT = [0, 1].map(() => new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false }));
  private focusPrev = texture(this.focusRT[0].texture, vec2(0.5));
  private focusCur = texture(this.focusRT[1].texture, vec2(0.5));
  private focusQuad: THREE.QuadMesh;
  private focusRate = uniform(0.1);
  private ping = 0;
  private last = performance.now();
  sunUV = uniform(new THREE.Vector2(0.5, 0.5));
  sunVis = uniform(0);
  aspect = uniform(1.6);
  shaftStrength: any;
  private _v = new THREE.Vector3();
  grade = {
    saturation: uniform(1.1),
    contrast: uniform(1.1),
    shadowTint: uniform(new THREE.Color(0.99, 1.0, 1.015)),  // cool, slightly teal shadows
    highTint: uniform(new THREE.Color(1.03, 1.0, 0.95)),     // warm highlights
    vignette: uniform(0.26),
    grain: uniform(0.022),
  };

  constructor(private renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.rp = new THREE.RenderPipeline(renderer);
    this.rp.outputColorTransform = false;   // tone-mapped explicitly so the grade runs in display space
    const sp = pass(scene, camera, { samples: QUALITY.msaa } as any);
    if (QUALITY.ao) sp.setMRT(mrt({ output, normal: normalView }));
    const color = sp.getTextureNode('output');
    const depth = sp.getTextureNode('depth');
    const normal = QUALITY.ao ? sp.getTextureNode('normal') : null;

    // --- ambient occlusion ---
    // (skipped on the low preset: GTAO + denoise are full-screen passes a tablet can't afford)
    let lit: any = vec4(color.rgb, 1.0), aoPass: any = null;
    if (QUALITY.ao) {
      aoPass = ao(depth, normal, camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 4;            // cm: contact shadows at insect scale
      aoPass.scale.value = 1.6;
      aoPass.distanceExponent.value = 1.2;
      aoPass.thickness.value = 1.5;
      aoPass.samples.value = 16;
      const aoTex: any = denoise(aoPass.getTextureNode(), depth, normal, camera);
      const aoV = mix(1.0, pow(aoTex.r, this.aoCurve), this.aoStrength);
      lit = vec4(color.rgb.mul(aoV), 1.0);
    }

    // --- autofocus: harmonic mean of 9 depth taps around the view centre, eased over time ---
    // (inside the 1x1 quad pass cameraNear/cameraFar would be the quad's own camera: use the game camera's)
    const camNear = uniform((camera as any).near), camFar = uniform((camera as any).far);
    this._camPlanes = [camNear, camFar, camera];
    const viewDist = (u) => perspectiveDepthToViewZ(depth.sample(u).r, camNear, camFar).negate();
    const focusFn = Fn(() => {
      // geometric mean (log space): robust to a single stray blade without ignoring what's centred
      const lg = float(0).toVar();
      for (const [x, y] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
        lg.addAssign(log(clamp(viewDist(vec2(0.5 + x * 0.03, 0.5 + y * 0.045)), 2.5, 1500)));
      }
      const target = exp(lg.div(9));
      const prev = this.focusPrev.r;
      // ease in reciprocal space (like turning a focus ring), so near and far pulls feel even
      const eased = float(1).div(mix(float(1).div(max(prev, 0.5)), float(1).div(target), this.focusRate));
      const auto = prev.greaterThan(0.5).select(eased, target);
      return vec4(this.manualFocus.greaterThan(0).select(this.manualFocus, auto), 0, 0, 1);
    });
    const fm = new THREE.NodeMaterial();
    fm.fragmentNode = focusFn();
    this.focusQuad = new THREE.QuadMesh(fm);
    const focus = max(this.focusCur.r, 1.0);

    // --- macro depth of field ---
    // Physical blur grows with |1 - focus/z| and scales ~1/focus. DepthOfFieldNode computes
    // CoC = smoothstep(0, focalLength, |(-viewZ) - focusDistance|), so it is fed a remapped "viewZ"
    // whose offset from the focus is K*(1 - focus/z), with focalLength = 1. Sign is kept for near/far fields.
    const z = sp.getViewZNode().negate();
    const K = clamp(float(10).div(focus), 0.1, 1.0).mul(this.dofStrength);
    const remapped = focus.add(K.mul(float(1).sub(focus.div(max(z, 0.5))))).negate();
    const dofRaw = dof(lit, remapped, focus, 1.0, 1.7);
    // DepthOfFieldNode's final max-dilation gives every bright gap a hard polygonal edge ("stained glass").
    // A soft gaussian over the out-of-focus regions rounds them into creamy bokeh.
    const coc = smoothstep(0.0, 1.0, K.mul(float(1).sub(focus.div(max(z, 0.5)))).abs());
    const soft = gaussianBlur(dofRaw, 1.0, 2, { resolutionScale: 0.5 });
    const dofPass = mix(dofRaw, soft, coc.mul(coc).mul(0.85));

    // --- light shafts: sky seen through grass and leaves, smeared radially away from the sun ---
    // (screen-space; only open sky emits, so blades, canopy and the distant tree line all cut the beams)
    const sunUV = this.sunUV, sunVis = this.sunVis;
    const sky = smoothstep(25000.0, 35000.0, z);
    const toSun = uv().sub(sunUV).mul(vec2(this.aspect, 1.0));
    const nearSun = pow(smoothstep(0.7, 0.0, length(toSun)), 1.5);
    const maskTex = rtt(vec4(vec3(min(luminance(color.rgb), 4.0).mul(sky).mul(nearSun)), 1.0), null, null, { resolutionScale: 0.5 });
    const shaftFn = Fn(() => {
      const N = QUALITY.shaftSamples;
      const p = uv().toVar();
      const step = sunUV.sub(p).div(N).mul(0.85);
      const jitter = fract(sin(dot(screenCoordinate.xy, vec2(12.9898, 78.233))).mul(43758.5453));
      p.addAssign(step.mul(jitter));
      const acc = float(0).toVar(), w = float(1).toVar();
      Loop({ start: int(0), end: int(N), type: 'int', condition: '<' }, () => {
        acc.addAssign(maskTex.sample(p).r.mul(w));
        w.mulAssign(0.955);
        p.addAssign(step);
      });
      return vec4(vec3(acc.div(N)), 1.0);
    });
    const shaftTex = rtt(shaftFn(), null, null, { resolutionScale: 0.5 });
    this.shaftStrength = uniform(0.5);
    const shafts = shaftTex.sample(uv()).r.mul(sunVis).mul(this.shaftStrength);
    const withShafts = vec4(dofPass.rgb.add(ATMOS.lightColor.mul(shafts).mul(0.6)), 1.0);

    // --- bloom (HDR, before tone mapping) ---
    const bloomPass = bloom(withShafts, 0.12, 0.5, 3.5);   // only true highlights: sun glints, the sun itself
    const hdr = withShafts.add(bloomPass);

    // --- tone map + grade ---
    const g = this.grade;
    const graded = Fn(() => {
      const c = renderOutput(hdr).rgb.toVar();   // Neutral tone mapping + sRGB
      const l = luminance(c);
      c.assign(c.mul(mix(g.shadowTint, g.highTint, smoothstep(0.15, 0.75, l))));   // split tone
      // pull acid yellow-greens back toward a natural leaf green
      const yg = smoothstep(0.08, 0.3, c.g.sub(c.b)).mul(smoothstep(0.75, 0.95, c.r.div(max(c.g, 1e-3))));
      c.assign(mix(c, vec3(c.r.mul(0.88), c.g, c.b.add(c.g.mul(0.03))), yg.mul(0.6)));
      c.assign(mix(vec3(luminance(c)), c, g.saturation));
      c.assign(clamp(c.sub(0.5).mul(g.contrast).add(0.5), 0, 1));
      const d = uv().sub(0.5).mul(vec2(1.0, 0.8));
      c.mulAssign(float(1).sub(g.vignette.mul(smoothstep(0.25, 0.75, length(d)))));
      const n = fract(sin(dot(screenCoordinate.xy.add(fract(time.mul(13.7)).mul(1000)), vec2(12.9898, 78.233))).mul(43758.5453));
      c.addAssign(n.sub(0.5).mul(g.grain).mul(float(1.2).sub(l)));
      return vec4(c, 1.0);
    });
    this.rp.outputNode = graded();
    this.scenePass = sp; this.aoPass = aoPass; this.dofPass = dofPass; this.bloomPass = bloomPass;
  }

  /** Toggle AO for A/B comparison (keeps the MRT pass). */
  setAO(on: boolean) { this.aoStrength.value = on ? 0.9 : 0; }

  /** Current autofocus distance isn't read back to the CPU (it lives on the GPU). */
  render() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    this.focusRate.value = 1 - Math.exp(-dt * 7);
    if (this.focusTarget) this.manualFocus.value = this.focusTarget();
    const [cn, cf, cam] = this._camPlanes; cn.value = cam.near; cf.value = cam.far;
    // sun position on screen, and how much the beams should show (facing the sun, sun above horizon, daytime)
    const sd = ATMOS.sunDir.value as THREE.Vector3;
    const v = this._v.copy(sd).multiplyScalar(1e6).add(cam.position).project(cam);
    this.sunUV.value.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5);
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    const facing = Math.max(0, fwd.dot(sd));
    this.aspect.value = cam.aspect;
    this.sunVis.value = Math.pow(facing, 2.0) * Math.min(1, Math.max(0, sd.y * 8)) * (ATMOS.day.value as number);
    const src = this.focusRT[this.ping], dst = this.focusRT[1 - this.ping];
    this.focusPrev.value = src.texture;
    this.focusCur.value = dst.texture;
    const prevRT = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(dst);
    this.focusQuad.render(this.renderer);
    this.renderer.setRenderTarget(prevRT);
    this.ping = 1 - this.ping;
    this.rp.render();
  }
}
