// World layout, terrain height, grass density, colliders. 1 unit = 1 cm.
import { makeNoise, smoothstep, clamp } from './noise.js';

export const N = makeNoise(1337);
export const WORLD_HALF = 2200;           // playable radius-ish (22 m)
export const POND = { x: 430, z: -300, r: 170, y: 0 };
export const ANTHILL = { x: 300, z: 340 };
export const OAK = { x: -560, z: 420 };
export const SPAWN = { x: 30, z: 10 };

// worn trail polyline (bare dirt, less grass)
const TRAIL = [[-2400, -900], [-1200, -420], [-500, -140], [-120, -120], [260, 60], [900, 520], [2400, 1100]];
function trailDist(x, z) {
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

export function baseHeight(x, z) {
  let h = N.fbm2(x * 0.00045, z * 0.00045, 4) * 120;
  h += N.n2(x * 0.0032 + 7.1, z * 0.0032) * 15;
  h += N.n2(x * 0.017, z * 0.017) * 2.8;
  h += N.n2(x * 0.065, z * 0.065) * 0.75;
  h += N.n2(x * 0.23, z * 0.23) * 0.2;
  const dp = Math.hypot(x - POND.x, z - POND.z) / POND.r;
  h -= 26 * (1 - smoothstep(0.0, 1.25, dp)) + 6 * (1 - smoothstep(0.0, 0.5, dp));
  const da = Math.hypot(x - ANTHILL.x, z - ANTHILL.z);
  h += 10 * Math.exp(-(da * da) / (2 * 24 * 24));
  const td = trailDist(x, z);
  h -= 1.6 * (1 - smoothstep(10, 34, td));
  return h;
}

// compute pond water level once
{
  let m = 1e9;
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    m = Math.min(m, baseHeight(POND.x + Math.cos(a) * POND.r * 0.95, POND.z + Math.sin(a) * POND.r * 0.95));
  }
  POND.y = m - 1.5;
}

export function moss(x, z) {
  const dOak = Math.hypot(x - OAK.x, z - OAK.z);
  let m = smoothstep(0.15, 0.55, N.n2(x * 0.012 + 40, z * 0.012));
  m = Math.max(m, 1 - smoothstep(150, 520, dOak));
  return m;
}

// Grass density 0..1 (clump structure + clearings + trail + pond + under-tree thinning)
export function grassDensity(x, z, hh) {
  let d = smoothstep(-0.35, 0.35, N.n2(x * 0.006, z * 0.006) * 0.7 + N.n2(x * 0.025, z * 0.025) * 0.45 + 0.15);
  d *= 0.55 + 0.45 * smoothstep(-0.4, 0.4, N.n2(x * 0.08 + 9, z * 0.08));
  d *= smoothstep(12, 46, trailDist(x, z));
  const dp = Math.hypot(x - POND.x, z - POND.z);
  if (dp < POND.r * 1.3 && (hh ?? baseHeight(x, z)) < POND.y + 0.5) d = 0;
  const dOak = Math.hypot(x - OAK.x, z - OAK.z);
  d *= 0.25 + 0.75 * smoothstep(120, 650, dOak);
  const da = Math.hypot(x - ANTHILL.x, z - ANTHILL.z);
  d *= smoothstep(18, 45, da);
  const ds = Math.hypot(x - SPAWN.x, z - SPAWN.z);
  d *= 0.35 + 0.65 * smoothstep(8, 40, ds);   // small clearing at spawn
  d *= 1 - blockedArea(x, z);
  return clamp(d, 0, 1);
}
export function nearPond(x, z) { return Math.hypot(x - POND.x, z - POND.z) / POND.r; }

// ---------- colliders ----------
// Each collider: {x,z,r, height(x,z) -> number|-Infinity, block?:bool, kind}
const CELL = 64;
const grid = new Map();
export const colliders = [];
function key(i, j) { return i * 73856093 ^ j * 19349663; }
export function addCollider(c) {
  colliders.push(c);
  const i0 = Math.floor((c.x - c.r) / CELL), i1 = Math.floor((c.x + c.r) / CELL);
  const j0 = Math.floor((c.z - c.r) / CELL), j1 = Math.floor((c.z + c.r) / CELL);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const k = key(i, j); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(c);
  }
}
export function collidersAt(x, z) { return grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) || []; }
function blockedArea(x, z) {
  const list = collidersAt(x, z);
  let b = 0;
  for (const c of list) {
    if (!c.noGrass) continue;
    const d = Math.hypot(x - c.x, z - c.z) / (c.footR || c.r);
    if (d < 1) b = Math.max(b, 1 - smoothstep(0.75, 1.0, d));
  }
  return b;
}

export function terrainHeight(x, z) { return baseHeight(x, z); }

// Walkable support height: terrain or the top of any object
export function supportHeight(x, z) {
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
export function supportNormal(x, z, out, e = 0.35) {
  const hx = supportHeight(x + e, z) - supportHeight(x - e, z);
  const hz = supportHeight(x, z + e) - supportHeight(x, z - e);
  out.set(-hx, 2 * e, -hz).normalize();
  return out;
}
// Solid blockers (tree trunks etc.) push the player out
export function resolveBlockers(p, radius) {
  const list = collidersAt(p.x, p.z);
  for (const c of list) {
    if (!c.block) continue;
    if (c.blockTop !== undefined && p.y > c.blockTop) continue;
    const dx = p.x - c.x, dz = p.z - c.z;
    const d = Math.hypot(dx, dz), rr = c.blockR + radius;
    if (d < rr && d > 1e-4) { p.x = c.x + dx / d * rr; p.z = c.z + dz / d * rr; }
  }
}
