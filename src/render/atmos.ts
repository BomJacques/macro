// @ts-nocheck
// Shared atmosphere state: written by SkySystem every frame, read by any material that needs
// to know where the light comes from, how strong it is, whether it is day, and where clouds are.
import * as THREE from 'three/webgpu';
import { uniform, vec2, vec3, float, Fn, smoothstep, max, mx_fractal_noise_float, positionWorld, clamp, mix } from 'three/tsl';

export const ATMOS = {
  /** Direction toward the key light (sun by day, moon by night). */
  lightDir: uniform(new THREE.Vector3(0, 1, 0)),
  /** Direction toward the sun (may be below the horizon). */
  sunDir: uniform(new THREE.Vector3(0, 1, 0)),
  /** Direction toward the moon. */
  moonDir: uniform(new THREE.Vector3(0, -1, 0)),
  /** Key light colour times intensity (linear). */
  lightColor: uniform(new THREE.Color(1, 0.95, 0.85)),
  /** 1 in full day, 0 at night (smooth through twilight). */
  day: uniform(1),
  /** Sky cloud coverage 0..1 (drives the sky clouds and the ground shadows together). */
  cover: uniform(0.42),
  /** Accumulated wind drift of the cloud layer (cm). */
  cloudDrift: uniform(new THREE.Vector2(0, 0)),
  time: uniform(0),
};

const CLOUD_H = 120000;      // cloud base ~1.2 km
const CLOUD_SCALE = 1 / 26000; // cloud cells ~250 m across

/**
 * Fraction of direct light reaching a world point through the cloud layer (1 = clear, ~0.25 = under a cloud).
 * Projects the point up along the light direction to the cloud plane, so shadows sit where the clouds are.
 */
export const cloudLight = Fn(([wp]) => {
  const L = ATMOS.lightDir;
  const t = float(CLOUD_H).div(max(L.y, 0.12));
  const p = wp.xz.add(L.xz.mul(t)).add(ATMOS.cloudDrift).mul(CLOUD_SCALE);
  const n = mx_fractal_noise_float(vec3(p.x, p.y, ATMOS.time.mul(0.004)), 4).mul(0.5).add(0.5);
  // denser cover -> lower threshold; soft edges (a cloud's shadow penumbra is wide at this altitude)
  const thr = mix(0.78, 0.38, ATMOS.cover);
  const c = smoothstep(thr.sub(0.06), thr.add(0.1), n);
  return clamp(float(1).sub(c.mul(0.72)), 0.0, 1.0);
});

/** Convenience: cloud light at the current fragment. */
export const cloudLightHere = () => cloudLight(positionWorld);

/** Back-lit translucency strength: full by day, nearly none under the moon (it made leaves glow at night). */
export const TRANSLUCENCY_DAY = mix(float(0.06), float(1.0), ATMOS.day);
