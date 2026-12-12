// World layout, terrain height, grass density, colliders. 1 unit = 1 cm.
import { makeNoise, smoothstep, clamp, mulberry32 } from '../core/noise';

export const N = makeNoise(1337);
export const WORLD_HALF = 1500;           // vertical-slice playable radius (15 m)
export const POND = { x: 430, z: -300, r: 170, y: 0 };
export const ANTHILL = { x: 300, z: 340 };
// hero oak ~18 m north-west of spawn, roughly toward the morning sun (backlit from the spawn view)
export const OAK = { x: -1448, z: 1038 };
export const SPAWN = { x: 30, z: 10 };

// worn trail polyline (bare dirt, less grass)
export const TRAIL: number[][] = [[-2400, -900], [-1200, -420], [-500, -140], [-120, -120], [260, 60], [900, 520], [2400, 1100]];
function trailDist(x: number, z: number) {
  let best = 1e9;
  for (let i = 0; i < TRAIL.length - 1; i++) {
    const [ax, az] = TRAIL[i], [bx, bz] = TRAIL[i + 1];
    const dx = bx - ax, dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    const px = ax + dx * t - x, pz = az + dz * t - z;
    best = Math.min(best, px * px + pz * pz);
  }
  return Math.sqrt(best) + N.n2(x * 0.01, z * 0.01) * 18;
}

/** Meadow surface before the pond is carved. */
function meadowHeight(x: number, z: number) {
  let h = N.fbm2(x * 0.00045, z * 0.00045, 4) * 120;
  h += N.n2(x * 0.0032 + 7.1, z * 0.0032) * 15;
  h += N.n2(x * 0.017, z * 0.017) * 2.8;
  h += N.n2(x * 0.065, z * 0.065) * 0.75;
  h += N.n2(x * 0.23, z * 0.23) * 0.2;
  // hummocks: raised, rounded humps 0.5-2 m across (old tussock bases, frost heave) with flat runs between
  const hum = N.n2(x * 0.0075 + 3.3, z * 0.0075 - 5.1) + N.n2(x * 0.019, z * 0.019 + 8) * 0.35;
  h += Math.max(0, hum - 0.1) * 9;
  // shallow hollows that collect leaves and damp
  h -= Math.max(0, N.n2(x * 0.004 - 11, z * 0.004 + 2) - 0.35) * 14;
  return h;
}

// ---------- ground features: ant-nest entrances and molehills ----------
// Built as meshes (see world/ground.ts); listed here so grass can clear around them.
export interface Feature { kind: 'anthole' | 'molehill'; x: number; z: number; r: number; h: number; hole: number; }
export const FEATURES: Feature[] = [];
const FCELL = 64, fgrid = new Map<number, Feature[]>();
const fkey = (i: number, j: number) => i * 73856093 ^ j * 19349663;
function addFeature(f: Feature) {
  FEATURES.push(f);
  for (let i = Math.floor((f.x - f.r) / FCELL); i <= Math.floor((f.x + f.r) / FCELL); i++)
    for (let j = Math.floor((f.z - f.r) / FCELL); j <= Math.floor((f.z + f.r) / FCELL); j++) { const k = fkey(i, j); let a = fgrid.get(k); if (!a) fgrid.set(k, a = []); a.push(f); }
}
/** Rebuild the lookup after features were moved (ground.ts steps them off rocks). */
export function reindexFeatures() {
  const all = FEATURES.splice(0); fgrid.clear();
  for (const f of all) addFeature(f);
}
export function featuresAt(x: number, z: number) { return fgrid.get(fkey(Math.floor(x / FCELL), Math.floor(z / FCELL))) || []; }
{
  const r = mulberry32(9090), R = (a: number, b: number) => a + (b - a) * r();
  const okSpot = (x: number, z: number) => Math.hypot(x - POND.x, z - POND.z) > POND.r * 1.5 && Math.hypot(x - SPAWN.x, z - SPAWN.z) > 25;
  // a ring of entrances on and around the anthill
  for (let i = 0; i < 16; i++) { const a = R(0, 6.28), d = R(8, 70); const x = ANTHILL.x + Math.cos(a) * d, z = ANTHILL.z + Math.sin(a) * d; addFeature({ kind: 'anthole', x, z, r: R(4, 7.5), h: R(1.2, 2.3), hole: R(0.55, 0.9) }); }
  // scattered nests through the meadow, often in small groups
  for (let g = 0; g < 70; g++) {
    const gx = R(-1400, 1400), gz = R(-1400, 1400); if (!okSpot(gx, gz)) continue;
    const n = r() < 0.4 ? 1 + Math.floor(R(1, 4)) : 1;
    for (let k = 0; k < n; k++) addFeature({ kind: 'anthole', x: gx + R(-15, 15) * (k ? 1 : 0), z: gz + R(-15, 15) * (k ? 1 : 0), r: R(3, 6), h: R(0.8, 1.6), hole: R(0.45, 0.75) });
  }
  // a few molehills: big loose-soil domes, landmarks at this scale
  // one in view of the spawn point so it's found early
  addFeature({ kind: 'molehill', x: SPAWN.x - 95, z: SPAWN.z + 70, r: 26, h: 11, hole: 0 });
  for (let i = 0; i < 6; i++) { const x = R(-1300, 1300), z = R(-1300, 1300); if (okSpot(x, z)) addFeature({ kind: 'molehill', x, z, r: R(20, 30), h: R(8, 13), hole: 0 }); }
}

// Water level = mean meadow height around the rim, minus a little, so the pond sits naturally in the slope.
{
  let sum = 0;
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    sum += meadowHeight(POND.x + Math.cos(a) * POND.r, POND.z + Math.sin(a) * POND.r);
  }
  POND.y = sum / 96 - 3;
}

/**
 * Pond basin, designed rather than left to the noise: a bowl ~30 cm deep (a ladybird's lake) whose bed
 * meets the water ~10 cm outside r; outside, the bank is clamped to rise gently from the waterline
 * (never a cliff on the uphill side, never a breach on the downhill side) and blends back to the meadow.
 */
function pondShape(h: number, x: number, z: number) {
  const dp = Math.hypot(x - POND.x, z - POND.z) / POND.r;
  if (dp > 2.3) return h;
  const wob = N.n2(x * 0.012, z * 0.012) * 0.06;               // irregular shoreline
  const d = dp * (1 + wob);
  const W = POND.y;
  if (d < 1) {
    const bed = W - 2 - 28 * (1 - d * d) * (1 - d * d * 0.35);
    return bed + N.n2(x * 0.03, z * 0.03) * 1.5 * d;          // a few silt hummocks toward the edge
  }
  const target = W - 2 + 30 * (d - 1);
  const bank = Math.min(Math.max(h, target), target + 40 * (d - 1));
  const w = 1 - smoothstep(1.5, 2.2, d);
  return h + (bank - h) * w;
}

export function baseHeight(x: any, z: any) {
  let h = pondShape(meadowHeight(x, z), x, z);
  const da = Math.hypot(x - ANTHILL.x, z - ANTHILL.z);
  h += 10 * Math.exp(-(da * da) / (2 * 24 * 24));
  const td = trailDist(x, z);
  h -= 1.6 * (1 - smoothstep(10, 34, td));
  return h;
}

export function moss(x: any, z: any) {
  const dOak = Math.hypot(x - OAK.x, z - OAK.z);
  let m = smoothstep(0.15, 0.55, N.n2(x * 0.012 + 40, z * 0.012));
  m = Math.max(m, 1 - smoothstep(250, 900, dOak));
  return m;
}

// Grass density 0..1 (clump structure + clearings + trail + pond + under-tree thinning)
export function grassDensity(x: any, z: any, hh?: any) {
  let d = smoothstep(-0.35, 0.35, N.n2(x * 0.006, z * 0.006) * 0.7 + N.n2(x * 0.025, z * 0.025) * 0.45 + 0.15);
  d *= 0.55 + 0.45 * smoothstep(-0.4, 0.4, N.n2(x * 0.08 + 9, z * 0.08));
  d *= smoothstep(12, 46, trailDist(x, z));
  const dp = Math.hypot(x - POND.x, z - POND.z);
  if (dp < POND.r * 1.3 && (hh ?? baseHeight(x, z)) < POND.y + 0.5) d = 0;
  const dOak = Math.hypot(x - OAK.x, z - OAK.z);
  d *= 0.25 + 0.75 * smoothstep(220, 1100, dOak);   // thinner under the 22 m crown
  const da = Math.hypot(x - ANTHILL.x, z - ANTHILL.z);
  d *= smoothstep(18, 45, da);
  const ds = Math.hypot(x - SPAWN.x, z - SPAWN.z);
  d *= 0.35 + 0.65 * smoothstep(8, 40, ds);   // small clearing at spawn
  d *= 1 - blockedArea(x, z);
  for (const f of featuresAt(x, z)) { const df = Math.hypot(x - f.x, z - f.z); if (df < f.r * 1.3) d *= smoothstep(f.r * 0.55, f.r * 1.3, df); }
  return clamp(d, 0, 1);
}
export function nearPond(x: any, z: any) { return Math.hypot(x - POND.x, z - POND.z) / POND.r; }

// ---------- colliders ----------
// Each collider: {x,z,r, height(x,z) -> number|-Infinity, block?:bool, kind}
const CELL = 64;
const grid = new Map<number, any[]>();
export const colliders: any[] = [];
function key(i: any, j: any) { return i * 73856093 ^ j * 19349663; }
export function addCollider(c: any) {
  colliders.push(c);
  const i0 = Math.floor((c.x - c.r) / CELL), i1 = Math.floor((c.x + c.r) / CELL);
  const j0 = Math.floor((c.z - c.r) / CELL), j1 = Math.floor((c.z + c.r) / CELL);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const k = key(i, j); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(c);
  }
}
export function collidersAt(x: any, z: any) { return grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) || []; }
function blockedArea(x: any, z: any) {
  const list = collidersAt(x, z);
  let b = 0;
  for (const c of list) {
    if (!c.noGrass) continue;
    const d = Math.hypot(x - c.x, z - c.z) / (c.footR || c.r);
    if (d < 1) b = Math.max(b, 1 - smoothstep(0.75, 1.0, d));
  }
  return b;
}

export function terrainHeight(x: any, z: any) { return baseHeight(x, z); }

// Walkable support height: terrain or the top of any object
export function supportHeight(x: any, z: any) {
  let h = baseHeight(x, z);
  const list = collidersAt(x, z);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz > c.r * c.r) continue;
    const v = c.height(x, z);
    if (v > h) h = v;
  }
  return h;
}
export function supportNormal(x: any, z: any, out: any, e: number = 0.35) {
  const hx = supportHeight(x + e, z) - supportHeight(x - e, z);
  const hz = supportHeight(x, z + e) - supportHeight(x, z - e);
  out.set(-hx, 2 * e, -hz).normalize();
  return out;
}
// Solid blockers (tree trunks etc.) push the player out
export function resolveBlockers(p: any, radius: any) {
  const list = collidersAt(p.x, p.z);
  for (const c of list) {
    if (!c.block) continue;
    if (c.blockTop !== undefined && p.y > c.blockTop) continue;
    const dx = p.x - c.x, dz = p.z - c.z;
    const d = Math.hypot(dx, dz), rr = c.blockR + radius;
    if (d < rr && d > 1e-4) { p.x = c.x + dx / d * rr; p.z = c.z + dz / d * rr; }
  }
}
