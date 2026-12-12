// Quality presets. Tablets (touch-first devices) get a lighter preset plus adaptive resolution;
// override with ?quality=low|high in the URL.
import type * as THREE from 'three/webgpu';

const touchFirst = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
const params = new URLSearchParams(location.search);
const forced = params.get('quality');
const low = forced ? forced === 'low' : touchFirst;

export const QUALITY = {
  name: low ? 'low' : 'high',
  /** Upper bound for the render pixel ratio; adapt() moves below it when frames run long. */
  maxPixelRatio: low ? Math.min(devicePixelRatio, 1.0) : Math.min(devicePixelRatio, 1.5),
  pixelRatio: low ? Math.min(devicePixelRatio, 0.75) : Math.min(devicePixelRatio, 1.5),
  /**
   * Per-band grass overrides (near, mid, far). Low keeps the near band dense with enough segments for the
   * blades' arch (fewer segments turn bent blades into flat sheets) but over a shorter radius; the savings
   * come from the mid and far bands. Blades: high ~503k, low ~228k; no grass shadows on low.
   */
  grassBands: low ? [
    { sp: 0.5, S: 300, segs: 5, rOut: 72 },
    { sp: 1.35, S: 300, segs: 3, rIn: 62, rOut: 195 },
    { sp: 3.4, S: 210, segs: 2, rIn: 168, rOut: 350 },
  ] : null,
  grassShadows: !low,
  shadowMap: low ? 1024 : 2048,
  /** Cascaded-shadow splits (cm). Low keeps two cascades over a shorter range. */
  shadowSplits: low ? [120, 900] : [40, 200, 900, 5000],
  msaa: 4,   // cheap on tile-based tablet GPUs (resolved on-chip); without it DOF exaggerates aliased blade edges
  ao: !low,
  shaftSamples: low ? 16 : 40,
  reflectionScale: low ? 0.25 : 0.45,
  reflectionDist: low ? 1500 : 6000,
  /** Terrain chunk streaming radius (chunks of 1.6 m). */
  terrainRadius: low ? 7 : 11,
  /** Multiplier on how far small things (plants, creatures) are drawn. */
  drawDist: low ? 0.6 : 1,
  adaptive: low,
  /** Trees (hero trees + distant tree line) are off for now: their leaf cards dominated the frame on iPad. ?trees=1 brings them back. */
  trees: params.get('trees') === '1',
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
