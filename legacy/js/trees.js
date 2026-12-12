import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchMaterial, U } from './shaderlib.js';
import { mulberry32 } from './noise.js';
import { N, baseHeight, addCollider, OAK } from './world.js';

// Tapered tube along a polyline of points with radii.
function tube(points, radii, radial = 10, barkSeed = 0) {
  const pos = [], nor = [], uv = [], idx = [];
  const up = new THREE.Vector3(0, 1, 0), t = new THREE.Vector3(), nA = new THREE.Vector3(), bA = new THREE.Vector3(), v = new THREE.Vector3();
  let prevN = null;
  let len = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i < points.length - 1) t.subVectors(points[i + 1], p).normalize(); else t.subVectors(p, points[i - 1]).normalize();
    if (!prevN) { nA.crossVectors(t, Math.abs(t.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : up).normalize(); }
    else { nA.copy(prevN).sub(t.clone().multiplyScalar(prevN.dot(t))).normalize(); }
    prevN = nA.clone();
    bA.crossVectors(t, nA).normalize();
    if (i > 0) len += points[i].distanceTo(points[i - 1]);
    for (let r = 0; r <= radial; r++) {
      const a = (r / radial) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      v.set(0, 0, 0).addScaledVector(nA, c).addScaledVector(bA, s);
      // bark ridges displacement
      const ridge = 1 + 0.06 * Math.sin(a * 7 + len * 0.02 + barkSeed) + 0.04 * N.n2(a * 2 + barkSeed, len * 0.03);
      const rr = radii[i] * ridge;
      pos.push(p.x + v.x * rr, p.y + v.y * rr, p.z + v.z * rr);
      nor.push(v.x, v.y, v.z);
      uv.push(r / radial, len);
    }
  }
  for (let i = 0; i < points.length - 1; i++) for (let r = 0; r < radial; r++) {
    const a = i * (radial + 1) + r, b = a + radial + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export function barkMaterial(color = [0.16, 0.13, 0.1]) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.92 });
  return patchMaterial(m, {
    key: 'bark',
    frag: {
      color: `
        vec2 bu = vec2(vUvB.x*6.0, vUvB.y*0.025);
        float cr = vnoise(vec2(bu.x*3.0 + vnoise(bu*vec2(1.0,3.0))*2.0, bu.y*2.0));
        float plates = smoothstep(0.35, 0.6, cr);
        float lich = smoothstep(0.62, 0.75, fbm(vWorldPos.xz*0.02 + vWorldPos.y*0.013));
        vec3 bc = vec3(${color.join(',')}) * (0.4 + 0.9*plates) * (0.8+0.4*vnoise(vWorldPos.xy*0.3));
        bc = mix(bc, vec3(0.32,0.38,0.22), lich*0.8);
        bc = mix(bc, vec3(0.12,0.2,0.05), smoothstep(40.0, 0.0, vWorldPos.y - vBaseY)*0.5);
        diffuseColor.rgb = bc;
        float gB = plates*2.5 + vnoise(bu*vec2(30.0, 40.0))*0.3;
      `,
      head: `varying vec2 vUvB; varying float vBaseY;`,
      normal: `{
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
        float bx = dFdx(gB), by = dFdy(gB);
        vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
        float det = dot(sx, r1);
        normal = normalize(abs(det)*normal - sign(det)*(bx*r1 + by*r2)*0.9);
      }`,
    },
    vertex: {
      head: `varying vec2 vUvB; varying float vBaseY; attribute float aBaseY;`,
      position: `#include <begin_vertex>\n vUvB = uv; vBaseY = aBaseY;`,
    },
    ao: 'clamp(0.45 + (vWorldPos.y - vBaseY)*0.004, 0.45, 1.0)',
  });
}

// Leaf shape drawn mathematically in the fragment shader (no textures).
function leafMaterial(tint) {
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.55, alphaTest: 0.5 });
  m.alphaToCoverage = true;
  return patchMaterial(m, {
    key: 'leaf', translucency: 0.7, transTint: 'vec3(1.1,1.2,0.4)',
    vertex: {
      head: `varying vec2 vLuv; varying float vLc; attribute float aLc;`,
      position: `#include <begin_vertex>
        vLuv = uv; vLc = aLc;
        { vec4 ip = instanceMatrix * vec4(0,0,0,1);
          float sw = sin(uTime*1.3 + ip.x*0.01 + ip.z*0.013)*uWindStrength;
          transformed.x += sw * position.y * 0.15; transformed.z += sw*0.6 * position.y*0.1; }`,
    },
    frag: {
      head: `varying vec2 vLuv; varying float vLc;`,
      color: `
        vec2 q = vLuv*2.0-1.0;  // x across, y along (-1 base .. 1 tip)
        float yy = q.y*0.5+0.5;
        float wdt = sin(yy*3.14159) * (0.55 + 0.12*sin(yy*25.0)) * (1.0 - 0.3*yy);  // lobed oak-ish
        float inside = step(abs(q.x), wdt);
        if(inside < 0.5) discard;
        float vein = 1.0 - smoothstep(0.0, 0.04, abs(q.x));
        float side = 1.0 - smoothstep(0.0, 0.03, abs(fract((yy*7.0 - abs(q.x)*2.5))-0.5)*0.3);
        vec3 lc = mix(vec3(${tint[0]}), vec3(${tint[1]}), vLc);
        lc *= 0.85 + vein*0.25 + side*0.08;
        diffuseColor.rgb = lc;
      `,
    },
  });
}

function buildTree(rng, x, z, scale, kind) {
  const y0 = baseHeight(x, z) - 6;
  const branchGeos = [];
  const leafMats = [];
  const tips = [];
  function branch(p, dir, len, rad, depth) {
    const pts = [], rs = [];
    const seg = Math.max(3, Math.round(len / 60));
    let cur = p.clone(); const d = dir.clone();
    for (let i = 0; i <= seg; i++) {
      pts.push(cur.clone()); rs.push(rad * (1 - 0.55 * i / seg));
      d.x += (rng() - 0.5) * 0.18; d.z += (rng() - 0.5) * 0.18; d.y += depth === 0 ? 0.02 : -0.04 * (kind === 'oak' ? 1 : 0.3); d.normalize();
      cur.addScaledVector(d, len / seg);
    }
    const g = tube(pts, rs, Math.max(5, Math.round(14 - depth * 3)), rng() * 10);
    const by = new Float32Array(g.attributes.position.count).fill(y0 + 6);
    g.setAttribute('aBaseY', new THREE.BufferAttribute(by, 1));
    branchGeos.push(g);
    if (depth >= 3 || rad < 1.2) { tips.push({ p: cur.clone(), d: d.clone() }); return; }
    const kids = depth === 0 ? 6 : 3 + Math.floor(rng() * 2);
    for (let k = 0; k < kids; k++) {
      const tt = depth === 0 ? 0.42 + 0.55 * (k / kids) : 0.3 + rng() * 0.7;
      const idx = Math.min(pts.length - 1, Math.floor(tt * (pts.length - 1)));
      const a = rng() * Math.PI * 2;
      const nd = new THREE.Vector3(Math.cos(a), depth === 0 ? 0.35 + rng() * 0.5 : rng() * 0.8 - 0.1, Math.sin(a)).normalize().lerp(d, 0.25).normalize();
      branch(pts[idx], nd, len * (0.5 + rng() * 0.2), rs[idx] * 0.55, depth + 1);
    }
  }
  const trunkH = (kind === 'oak' ? 520 : 750) * scale;
  // roots flare
  for (let r = 0; r < 6; r++) {
    const a = r / 6 * Math.PI * 2 + rng();
    const pts = [], rs = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      pts.push(new THREE.Vector3(x + Math.cos(a) * t * 120 * scale, y0 + 70 * scale * (1 - t) * (1 - t) - 2 + 5, z + Math.sin(a) * t * 120 * scale));
      rs.push((22 - 18 * t) * scale);
    }
    const g = tube(pts, rs, 8, rng() * 10);
    g.setAttribute('aBaseY', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(y0 + 6), 1));
    branchGeos.push(g);
  }
  branch(new THREE.Vector3(x, y0, z), new THREE.Vector3(0, 1, 0), trunkH, 38 * scale, 0);
  const wood = mergeGeometries(branchGeos);
  // leaves: clusters around tips
  const leaves = [];
  for (const t of tips) {
    const n = 110 + Math.floor(rng() * 60);
    for (let i = 0; i < n; i++) {
      const o = new THREE.Vector3((rng() - 0.5), (rng() - 0.3), (rng() - 0.5)).multiplyScalar(140 * scale);
      leaves.push({ p: t.p.clone().add(o), r: rng() * 6.28, tilt: rng(), c: rng() });
    }
  }
  return { wood, leaves, tips, y0, trunkH, x, z, scale };
}

export class Trees {
  constructor(scene) {
    this.scene = scene;
    const rng = mulberry32(99);
    const bark = barkMaterial();
    const leafM = leafMaterial([[0.09, 0.2, 0.03], [0.2, 0.32, 0.06]]);
    const leafG = new THREE.PlaneGeometry(9, 12); leafG.translate(0, 6, 0);
    leafG.setAttribute('aLc', new THREE.InstancedBufferAttribute(new Float32Array(1), 1));
    const spots = [
      [OAK.x, OAK.z, 1.25, 'oak'],
      [-1500, -900, 1.1, 'oak'], [1700, -1400, 1.0, 'ash'], [2100, 700, 1.2, 'oak'], [-2000, 1500, 1.0, 'ash'],
      [600, 2100, 1.1, 'oak'], [-600, -2200, 1.05, 'ash'], [2600, -300, 1.0, 'oak'], [-2700, 200, 1.1, 'oak'], [1200, 1700, 0.9, 'ash'],
    ];
    this.canopies = [];
    this.list = [];
    for (const [x, z, s, kind] of spots) {
      const t = buildTree(rng, x, z, s, kind);
      const wood = new THREE.Mesh(t.wood, bark);
      wood.castShadow = true; wood.receiveShadow = true;
      scene.add(wood);
      const count = t.leaves.length;
      const lg = leafG.clone();
      const lc = new Float32Array(count);
      const im = new THREE.InstancedMesh(lg, leafM, count);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
      t.leaves.forEach((l, i) => {
        e.set(-0.6 - l.tilt * 1.4, l.r, (rng() - 0.5) * 0.8);
        q.setFromEuler(e);
        const sc = (0.8 + rng() * 0.5) * t.scale;
        m4.compose(l.p, q, new THREE.Vector3(sc, sc, sc));
        im.setMatrixAt(i, m4);
        lc[i] = l.c;
      });
      lg.setAttribute('aLc', new THREE.InstancedBufferAttribute(lc, 1));
      im.castShadow = true; im.receiveShadow = true;
      im.computeBoundingSphere();
      scene.add(im);
      // canopy ellipsoid from tips
      const box = new THREE.Box3(); t.tips.forEach(tp => box.expandByPoint(tp.p));
      const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
      this.canopies.push({ c, rh: Math.max(sz.x, sz.z) * 0.5 + 60, rv: sz.y * 0.5 + 60, trunkR: 34 * s, trunkTop: c.y - sz.y * 0.4 });
      addCollider({ x, z, r: 50 * s, block: true, blockR: 36 * s, kind: 'trunk', height: () => -Infinity, noGrass: true, footR: 70 * s });
      this.list.push(t);
    }
    // feed canopies to shader uniforms (nearest first is done per-frame)
    this.updateUniforms(0, 0);
    this._buildBackdrop(rng);
  }
  updateUniforms(px, pz) {
    const sorted = this.canopies.slice().sort((a, b) => Math.hypot(a.c.x - px, a.c.z - pz) - Math.hypot(b.c.x - px, b.c.z - pz));
    const n = Math.min(16, sorted.length);
    for (let i = 0; i < n; i++) {
      const c = sorted[i];
      U.uCanopy.value[i].set(c.c.x, c.c.y, c.c.z, c.rh);
      U.uCanopyB.value[i].set(c.rv, 1.0, c.trunkR, 0);
    }
    U.uCanopyCount.value = n;
  }
  // distant tree line / hedgerow silhouettes far away
  _buildBackdrop(rng) {
    const geos = [];
    for (let i = 0; i < 70; i++) {
      const a = (i / 70) * Math.PI * 2 + rng() * 0.05;
      const r = 4200 + rng() * 2600;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = 900 + rng() * 1400, w = 500 + rng() * 700;
      const g = new THREE.IcosahedronGeometry(1, 3);
      const p = g.attributes.position;
      for (let k = 0; k < p.count; k++) {
        const vx = p.getX(k), vy = p.getY(k), vz = p.getZ(k);
        const n = 1 + N.n3(vx * 2 + i, vy * 2, vz * 2) * 0.25;
        p.setXYZ(k, x + vx * w * n, baseHeight(x, z) + h * 0.55 + vy * h * 0.6 * n, z + vz * w * n);
      }
      g.computeVertexNormals();
      geos.push(g);
      const tr = new THREE.CylinderGeometry(20, 40, h * 0.6, 6); tr.translate(x, baseHeight(x, z) + h * 0.3, z);
      geos.push(tr);
    }
    const merged = mergeGeometries(geos.map(g => g.index ? g.toNonIndexed() : g));
    merged.computeVertexNormals();
    const m = patchMaterial(new THREE.MeshStandardMaterial({ color: 0x1d3010, roughness: 1 }), { key: 'backdrop', translucency: 0.2 });
    const mesh = new THREE.Mesh(merged, m);
    this.scene.add(mesh);
  }
}
