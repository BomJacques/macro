// Quality presets. Tablets (touch-first devices) get a lighter preset plus adaptive resolution;
// override with ?quality=low|high in the URL.
import type * as THREE from 'three/webgpu';

const touchFirst = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
const forced = new URLSearchParams(location.search).get('quality');
const low = forced ? forced === 'low' : touchFirst;

export const QUALITY = {
  name: low ? 'low' : 'high',
  /** Upper bound for the render pixel ratio; adapt() moves below it when frames run long. */
  maxPixelRatio: low ? Math.min(devicePixelRatio, 1.0) : Math.min(devicePixelRatio, 1.5),
  pixelRatio: low ? Math.min(devicePixelRatio, 0.85) : Math.min(devicePixelRatio, 1.5),
  grassScale: low ? 0.7 : 1,
  shadowMap: low ? 1024 : 2048,
  adaptive: low,
  _t: 0, _frames: 0,
  /** Dynamic resolution: hold ~30 fps on tablets by trading pixel ratio in 0.05 steps. */
  adapt(renderer: THREE.WebGPURenderer, dt: number) {
    if (!this.adaptive) return;
    this._t += dt; this._frames++;
    if (this._t < 2) return;
    const fps = this._frames / this._t; this._t = 0; this._frames = 0;
    let pr = this.pixelRatio;
    if (fps < 27) pr = Math.max(0.5, pr - 0.05);
    else if (fps > 45) pr = Math.min(this.maxPixelRatio, pr + 0.05);
    if (pr !== this.pixelRatio) { this.pixelRatio = pr; renderer.setPixelRatio(pr); }
  },
};
