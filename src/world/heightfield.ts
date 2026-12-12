import * as THREE from 'three/webgpu';
import { baseHeight, grassDensity, N } from './world';
import { smoothstep, hashInt } from '../core/noise';

// CPU-generated field, uploaded as an RGBA float texture:
//   R height · G grass density · B meadow patch (0 short, fine sward .. 1 tall, lush, broad) · A tussock (0 gap .. 1 clump centre)
// GPU grass and CPU climbing both read it with identical manual bilinear filtering.
export const HF = { half: 2000, texel: 2.5, size: 1600, data: null as Float32Array | null, tex: null as THREE.DataTexture | null };

export async function buildHeightfield(onProgress: (f: number) => void) {
  const { size, texel, half } = HF;
  const data = new Float32Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const z = -half + j * texel;
    for (let i = 0; i < size; i++) {
      const x = -half + i * texel;
      const h = baseHeight(x, z);
      let d = grassDensity(x, z, h);
      // meadow patches, 2-6 m: some ground is tall and lush, some short and fine (soil, moisture, old mowing lines)
      const patch = smoothstep(-0.45, 0.45, N.n2(x * 0.0035 + 41, z * 0.0035 - 7) * 0.8 + N.n2(x * 0.011, z * 0.011 + 23) * 0.45);
      // tussocks: jittered cellular clumps 10-35 cm across with bare runs between (tighter and denser in lush patches)
      const cell = 34 - 10 * patch, gx = Math.floor(x / cell), gz = Math.floor(z / cell);
      let tus = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const hh = hashInt(gx + a, gz + b, 91);
        if ((hh & 1023) / 1023 < 0.18) continue;                       // empty cell: open sward
        const cx = (gx + a + ((hh >>> 10) & 255) / 255) * cell, cz = (gz + b + ((hh >>> 18) & 255) / 255) * cell;
        const r = cell * (0.28 + 0.3 * (((hh >>> 26) & 63) / 63));
        tus = Math.max(tus, smoothstep(r, r * 0.25, Math.hypot(x - cx, z - cz)));
      }
      tus = Math.max(tus * (0.85 + 0.3 * N.n2(x * 0.2, z * 0.2)), 0);
      d *= 0.22 + 0.95 * tus;
      d *= 0.75 + 0.4 * patch;
      const o = (j * size + i) * 4;
      data[o] = h; data[o + 1] = Math.min(1, d); data[o + 2] = patch; data[o + 3] = Math.min(1, tus);
    }
    if (j % 50 === 0) { onProgress(j / size); await new Promise(r => setTimeout(r, 0)); }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  HF.data = data; HF.tex = tex;
  return tex;
}

// identical to the TSL sampler in grass.ts
export function sampleHF(x: number, z: number, out = [0, 0, 0, 0]) {
  const { size, texel, half, data } = HF;
  const u = (x + half) / texel, v = (z + half) / texel;
  const iu = Math.floor(u), iv = Math.floor(v);
  const fu = u - iu, fv = v - iv;
  const cl = (n: number) => Math.min(size - 1, Math.max(0, n));
  const i0 = cl(iu), i1 = cl(iu + 1), j0 = cl(iv), j1 = cl(iv + 1);
  for (let c = 0; c < 4; c++) {
    const a = data![(j0 * size + i0) * 4 + c], b = data![(j0 * size + i1) * 4 + c];
    const d = data![(j1 * size + i0) * 4 + c], e = data![(j1 * size + i1) * 4 + c];
    out[c] = (a + (b - a) * fu) + ((d + (e - d) * fu) - (a + (b - a) * fu)) * fv;
  }
  return out;
}
