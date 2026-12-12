import * as THREE from 'three';
import { patchMaterial } from './shaderlib.js';
import { baseHeight, grassDensity, moss, POND } from './world.js';

// Three nested terrain rings. Inner rings are rebuilt around the player; outer rings sink under inner ones.
function makeRingGeometry(size, segs) {
  const g = new THREE.BufferGeometry();
  const n = (segs + 1) * (segs + 1);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('aDens', new THREE.BufferAttribute(new Float32Array(n), 1));
  g.setAttribute('aMoss', new THREE.BufferAttribute(new Float32Array(n), 1));
  const idx = new Uint32Array(segs * segs * 6);
  let k = 0;
  for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) {
    const a = j * (segs + 1) + i, b = a + 1, c = a + segs + 1, d = c + 1;
    idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
  }
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.userData = { size, segs };
  return g;
}

function* fillRing(g, cx, cz, withAttribs) {
  const { size, segs } = g.userData;
  const pos = g.attributes.position.array, nor = g.attributes.normal.array;
  const dens = g.attributes.aDens.array, ms = g.attributes.aMoss.array;
  const step = size / segs, half = size / 2;
  const hs = new Float32Array((segs + 3) * (segs + 3));
  for (let j = -1; j <= segs + 1; j++) for (let i = -1; i <= segs + 1; i++) {
    hs[(j + 1) * (segs + 3) + (i + 1)] = baseHeight(cx - half + i * step, cz - half + j * step);
    if (i === segs + 1 && j % 24 === 0) yield;
  }
  const H = (i, j) => hs[(j + 1) * (segs + 3) + (i + 1)];
  for (let j = 0; j <= segs; j++) for (let i = 0; i <= segs; i++) {
    const v = j * (segs + 1) + i;
    const x = cx - half + i * step, z = cz - half + j * step;
    pos[v * 3] = x; pos[v * 3 + 1] = H(i, j); pos[v * 3 + 2] = z;
    const nx = H(i - 1, j) - H(i + 1, j), nz = H(i, j - 1) - H(i, j + 1), ny = 2 * step;
    const l = Math.hypot(nx, ny, nz);
    nor[v * 3] = nx / l; nor[v * 3 + 1] = ny / l; nor[v * 3 + 2] = nz / l;
    if (withAttribs) { dens[v] = grassDensity(x, z, H(i, j)); ms[v] = moss(x, z); }
    else { dens[v] = 0.6; ms[v] = 0.3; }
    if (i === segs && j % 16 === 0) yield;
  }
  g.attributes.position.needsUpdate = true; g.attributes.normal.needsUpdate = true;
  g.attributes.aDens.needsUpdate = true; g.attributes.aMoss.needsUpdate = true;
  g.computeBoundingSphere();
  g.userData.cx = cx; g.userData.cz = cz;
}

function groundMaterial(inner) {
  const uni = { uInnerC: { value: new THREE.Vector2() }, uInnerHalf: { value: inner ? 1e6 : 0 }, uDrop: { value: 0 }, uWaterY: { value: POND.y } };
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
  patchMaterial(m, {
    key: 'ground',
    uniforms: uni,
    vertex: {
      head: `attribute float aDens; attribute float aMoss; varying float vDens; varying float vMoss;
             uniform vec2 uInnerC; uniform float uInnerHalf; uniform float uDrop;`,
      position: `#include <begin_vertex>
        vDens = aDens; vMoss = aMoss;
        { vec2 dd = abs(transformed.xz - uInnerC); float mm = max(dd.x, dd.y);
          transformed.y -= uDrop * (1.0 - smoothstep(uInnerHalf*0.82, uInnerHalf*0.94, mm)); }`,
    },
    frag: {
      head: `varying float vDens; varying float vMoss; uniform float uWaterY;
             mat2 rot2(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }`,
      color: `
        vec2 wp = vWorldPos.xz;
        float n1 = fbm(wp*0.03);
        float n2 = vnoise(wp*0.9);
        float n3 = vnoise(wp*4.5);
        vec3 soil = vec3(0.075,0.05,0.033), soilDry = vec3(0.21,0.155,0.10);
        vec3 thatch = vec3(0.36,0.29,0.17), moss = vec3(0.10,0.20,0.035), mossHi = vec3(0.22,0.33,0.06);
        vec3 col = mix(soil, soilDry, smoothstep(0.35,0.72,n1) * (1.0-vDens*0.6));
        // crumbs / grit
        vec2 gc = floor(wp*3.0); float gr = h12(gc);
        float crumb = smoothstep(0.55, 0.3, length(fract(wp*3.0)-0.5 - (vec2(h12(gc+3.1),h12(gc+7.7))-0.5)*0.4)) * step(0.45, gr);
        col = mix(col, col*1.6 + vec3(0.02,0.015,0.01), crumb*0.6);
        // thatch strands
        float ang = vnoise(wp*0.05)*6.28;
        vec2 sp = rot2(ang)*wp;
        float strands = vnoise(sp*vec2(0.35, 7.0)) * vnoise(sp*vec2(0.2,3.0)+11.0);
        float thM = smoothstep(0.18, 0.42, strands) * (0.25 + vDens);
        col = mix(col, thatch*(0.55+0.7*n2), clamp(thM,0.0,1.0));
        // moss
        float mm = vMoss * smoothstep(0.35, 0.6, fbm(wp*0.07+5.0));
        col = mix(col, mix(moss, mossHi, n3), mm);
        // sand sparkle grains
        vec2 sc2 = floor(wp*14.0); float sg = h12(sc2);
        float spark = step(0.992, sg);
        // wet shore
        float wet = 1.0 - smoothstep(uWaterY, uWaterY+5.0, vWorldPos.y);
        col *= 1.0 - wet*0.55;
        diffuseColor.rgb = col;
        float gBump = n2*0.35 + n3*0.12 + crumb*0.18 + thM*0.12 + mm*0.25*vnoise(wp*12.0);
        float gSpark = spark; float gWet = wet; float gMoss = mm;
      `,
      rough: `roughnessFactor = mix(0.95, 0.25, gWet) - gSpark*0.6;`,
      normal: `{
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
        float bx = dFdx(gBump), by = dFdy(gBump);
        vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
        float det = dot(sx, r1);
        vec3 grad = sign(det)*(bx*r1 + by*r2);
        normal = normalize(abs(det)*normal - grad*1.0);
      }`,
    },
    ao: 'mix(1.0, 0.3, vDens) * mix(1.0, 0.8, gMoss)',
  });
  m.userData.uni = uni;
  return m;
}

const runAll = (it) => { for (const _ of it); };

export class Terrain {
  constructor(scene) {
    this.nearG = [makeRingGeometry(380, 190), makeRingGeometry(380, 190)];
    this.midG = [makeRingGeometry(2600, 170), makeRingGeometry(2600, 170)];
    this.near = new THREE.Mesh(this.nearG[0], groundMaterial(true));
    this.mid = new THREE.Mesh(this.midG[0], groundMaterial(false));
    this.far = new THREE.Mesh(makeRingGeometry(18000, 180), groundMaterial(false));
    for (const m of [this.near, this.mid, this.far]) { m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
    this.mid.material.userData.uni.uDrop.value = 6;
    this.far.material.userData.uni.uDrop.value = 30;
    runAll(fillRing(this.far.geometry, 0, 0, false));
    this.jobs = { near: null, mid: null };
    this.update(0, 0, true);
  }
  _swapNear(g) {
    this.near.geometry = g;
    const u = this.mid.material.userData.uni; u.uInnerC.value.set(g.userData.cx, g.userData.cz); u.uInnerHalf.value = 190;
  }
  _swapMid(g) {
    this.mid.geometry = g;
    const u = this.far.material.userData.uni; u.uInnerC.value.set(g.userData.cx, g.userData.cz); u.uInnerHalf.value = 1300;
  }
  update(px, pz, force = false) {
    const nsnap = 24, msnap = 240;
    const ncx = Math.round(px / nsnap) * nsnap, ncz = Math.round(pz / nsnap) * nsnap;
    const mcx = Math.round(px / msnap) * msnap, mcz = Math.round(pz / msnap) * msnap;
    if (force) {
      const g = this.nearG[0]; runAll(fillRing(g, ncx, ncz, true)); g.userData.cx = ncx; g.userData.cz = ncz; this._swapNear(g);
      const m = this.midG[0]; runAll(fillRing(m, mcx, mcz, true)); m.userData.cx = mcx; m.userData.cz = mcz; this._swapMid(m);
      return;
    }
    // near ring job
    if (this.jobs.near) {
      const r = this.jobs.near.it.next();
      if (r.done) { this._swapNear(this.jobs.near.g); this.jobs.near = null; }
    } else {
      const cur = this.near.geometry.userData;
      if (Math.abs(cur.cx - ncx) > 48 || Math.abs(cur.cz - ncz) > 48) {
        const g = this.nearG[0] === this.near.geometry ? this.nearG[1] : this.nearG[0];
        this.jobs.near = { g, it: fillRing(g, ncx, ncz, true) };
      }
    }
    if (this.jobs.mid) {
      const r = this.jobs.mid.it.next();
      if (r.done) { this._swapMid(this.jobs.mid.g); this.jobs.mid = null; }
    } else {
      const cur = this.mid.geometry.userData;
      if (cur.cx !== mcx || cur.cz !== mcz) {
        const g = this.midG[0] === this.mid.geometry ? this.midG[1] : this.midG[0];
        this.jobs.mid = { g, it: fillRing(g, mcx, mcz, true) };
      }
    }
  }
}
