import * as THREE from 'three';
import { patchMaterial, U } from './shaderlib.js';
import { mulberry32, clamp, smoothstep } from './noise.js';
import { supportHeight, supportNormal, resolveBlockers, baseHeight, POND, ANTHILL, SPAWN, OAK } from './world.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const rng = mulberry32(777);
const R = (a, b) => a + (b - a) * rng();
const UP = V(0, 1, 0);

// ---------- materials ----------
function chitin(color, opts = {}) {
  const m = new THREE.MeshPhysicalMaterial({ color, roughness: opts.rough ?? 0.35, clearcoat: opts.clear ?? 0.6, clearcoatRoughness: 0.25, sheen: opts.sheen ?? 0, sheenColor: new THREE.Color(opts.sheenColor ?? 0x806040), sheenRoughness: 0.6 });
  return patchMaterial(m, {
    key: 'chitin' + (opts.key || ''),
    vertex: { head: 'varying vec3 vObj;', position: '#include <begin_vertex>\n vObj = position;' },
    frag: {
      head: 'varying vec3 vObj;',
      color: opts.pattern || 'diffuseColor.rgb *= 0.85 + 0.3*vnoise3(vObj*12.0);',
      normal: opts.hair ? `{ vec3 hn = vec3(vnoise3(vObj*90.0)-0.5, vnoise3(vObj*90.0+7.0)-0.5, vnoise3(vObj*90.0+13.0)-0.5); normal = normalize(normal + hn*${opts.hair.toFixed(2)}); }` : '',
    },
    translucency: opts.trans || 0,
  });
}

// ---------- leg renderer: one InstancedMesh for every leg segment of a species ----------
class LegSegs {
  constructor(scene, mat, cap, rTop = 0.65) {
    const g = new THREE.CylinderGeometry(rTop, 1, 1, 6, 1); g.translate(0, 0.5, 0);
    this.mesh = new THREE.InstancedMesh(g, mat, cap);
    this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.n = 0; this.m4 = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.s = V(1, 1, 1); this.d = V();
    scene.add(this.mesh);
  }
  begin() { this.n = 0; }
  seg(a, b, r) {
    if (this.n >= this.mesh.count) return;
    this.d.subVectors(b, a); const L = this.d.length();
    this.q.setFromUnitVectors(UP, this.d.multiplyScalar(1 / (L || 1)));
    this.s.set(r, L, r);
    this.m4.compose(a, this.q, this.s);
    this.mesh.setMatrixAt(this.n++, this.m4);
  }
  end() { for (let i = this.n; i < this.mesh.count; i++) this.mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0)); this.mesh.instanceMatrix.needsUpdate = true; this.mesh.count = Math.max(this.n, 1); }
}

// ---------- arthropod base ----------
class Arthropod {
  constructor(scene, spec) {
    this.spec = spec;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.pos = V(spec.x, 0, spec.z); this.pos.y = supportHeight(this.pos.x, this.pos.z);
    this.heading = R(0, Math.PI * 2);
    this.speed = 0; this.vel = V();
    this.normal = V(0, 1, 0);
    this.legs = spec.legs.map(l => ({ ...l, foot: V(), lift: 0, stepping: false, from: V(), to: V(), t: 0 }));
    this.bodyY = spec.bodyH;
    this.state = 'wander'; this.timer = 0; this.target = V(spec.x, 0, spec.z);
    this.alive = true;
    this._q = new THREE.Quaternion(); this._m = new THREE.Matrix4();
    this.place();
    for (const l of this.legs) this.restWorld(l, l.foot);
  }
  restWorld(l, out) {
    out.set(l.rest[0], 0, l.rest[1]).applyQuaternion(this.group.quaternion).add(this.group.position);
    out.y = supportHeight(out.x, out.z);
    return out;
  }
  place() {
    const p = this.pos;
    const fwd = V(Math.cos(this.heading), 0, Math.sin(this.heading));
    supportNormal(p.x, p.z, this._n || (this._n = V()), this.spec.size * 0.5);
    this.normal.lerp(this._n, 0.15).normalize();
    const right = V().crossVectors(fwd, this.normal).normalize();
    const f2 = V().crossVectors(this.normal, right).normalize();
    this._m.makeBasis(f2, this.normal, right.negate());
    this.group.quaternion.setFromRotationMatrix(this._m);
    this.group.position.copy(p).addScaledVector(this.normal, this.bodyY);
  }
  moveToward(tx, tz, speed, dt, turnRate = 4) {
    const want = Math.atan2(tz - this.pos.z, tx - this.pos.x);
    let d = want - this.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
    this.heading += clamp(d, -turnRate * dt, turnRate * dt);
    this.speed += (speed - this.speed) * Math.min(1, dt * 6);
    const nx = this.pos.x + Math.cos(this.heading) * this.speed * dt;
    const nz = this.pos.z + Math.sin(this.heading) * this.speed * dt;
    if (baseHeight(nx, nz) < POND.y + 0.3 && Math.hypot(nx - POND.x, nz - POND.z) < POND.r * 1.4) { this.heading += 2; return; }
    this.pos.x = nx; this.pos.z = nz;
    resolveBlockers(this.pos, this.spec.size * 0.5);
    const gy = supportHeight(this.pos.x, this.pos.z);
    this.pos.y += (gy - this.pos.y) * Math.min(1, dt * 15);
  }
  animateLegs(dt, segs) {
    const sp = this.spec;
    const stepDur = clamp(sp.stride / Math.max(this.speed, 0.5) * 0.35, 0.05, 0.25);
    const stepping = [0, 0];
    for (const l of this.legs) if (l.stepping) stepping[l.group]++;
    const tmp = this._tmp || (this._tmp = V());
    for (const l of this.legs) {
      if (l.stepping) {
        l.t += dt / stepDur;
        if (l.t >= 1) { l.stepping = false; l.foot.copy(l.to); }
        else { l.foot.lerpVectors(l.from, l.to, l.t); l.foot.y += Math.sin(l.t * Math.PI) * sp.stride * 0.35; }
      } else {
        this.restWorld(l, tmp);
        tmp.x += Math.cos(this.heading) * this.speed * stepDur * 0.8;
        tmp.z += Math.sin(this.heading) * this.speed * stepDur * 0.8;
        if (tmp.distanceTo(l.foot) > sp.stride * 0.55 && stepping[1 - l.group] === 0) {
          l.stepping = true; l.t = 0; l.from.copy(l.foot); l.to.copy(tmp); l.to.y = supportHeight(tmp.x, tmp.z);
          stepping[l.group]++;
        }
      }
      // IK: hip -> knee -> foot
      const hip = V(l.hip[0], l.hip[1], l.hip[2]).applyQuaternion(this.group.quaternion).add(this.group.position);
      const a = l.len[0], b = l.len[1];
      const dv = V().subVectors(l.foot, hip);
      let d = dv.length();
      d = clamp(d, Math.abs(a - b) + 0.01, a + b - 0.01);
      const dir = dv.normalize();
      const along = (a * a - b * b + d * d) / (2 * d);
      const hgt = Math.sqrt(Math.max(0, a * a - along * along));
      const upP = this.normal.clone().addScaledVector(dir, -this.normal.dot(dir)).normalize();
      const knee = hip.clone().addScaledVector(dir, along).addScaledVector(upP, hgt);
      const foot = hip.clone().addScaledVector(dir, d);
      segs.seg(hip, knee, sp.legR);
      segs.seg(knee, foot, sp.legR * 0.7);
      if (l.len[2]) { const tip = foot.clone().addScaledVector(dir, l.len[2] * 0.6); tip.y = Math.min(tip.y, l.foot.y + 0.05); segs.seg(foot, tip, sp.legR * 0.45); }
    }
  }
}

// ---------- Wolf spider ----------
function spiderLegs(size) {
  const legs = [];
  const angs = [0.55, 0.2, -0.25, -0.65];
  angs.forEach((a, i) => {
    for (const side of [1, -1]) {
      const hx = 0.3 * size * Math.cos(a) - 0.1 * size, hz = side * 0.22 * size;
      const reach = (i === 0 || i === 3 ? 1.35 : 1.1) * size;
      legs.push({ hip: [hx + 0.05 * size, 0, hz], rest: [hx + Math.cos(a) * reach * (i === 3 ? 1.1 : 1), side * Math.abs(Math.sin(a + side * 0.0)) * reach * 0.9 + side * reach * 0.45], len: [0.62 * size * (i === 3 ? 1.15 : 1), 0.7 * size * (i === 3 ? 1.15 : 1), 0.3 * size], group: (i + (side > 0 ? 0 : 1)) % 2 });
    }
  });
  return legs;
}

export class WolfSpider extends Arthropod {
  constructor(scene, x, z, segs, mats, size = 2.2) {
    super(scene, { x, z, size, bodyH: 0.42 * size, stride: 0.9 * size, legR: 0.055 * size, legs: spiderLegs(size) });
    this.segs = segs;
    const ceph = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mats.body); ceph.scale.set(0.42 * size, 0.24 * size, 0.33 * size); ceph.position.set(0.18 * size, 0.06 * size, 0);
    const abd = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mats.abdomen); abd.scale.set(0.55 * size, 0.36 * size, 0.4 * size); abd.position.set(-0.55 * size, 0.12 * size, 0);
    this.group.add(ceph, abd);
    // eyes: two large forward, others small, glossy black
    const eyeG = new THREE.SphereGeometry(1, 14, 10);
    const eyes = [[0.58, 0.18, 0.07, 0.065], [0.58, 0.18, -0.07, 0.065], [0.5, 0.27, 0.11, 0.05], [0.5, 0.27, -0.11, 0.05], [0.6, 0.1, 0.13, 0.03], [0.6, 0.1, -0.13, 0.03], [0.61, 0.1, 0.045, 0.025], [0.61, 0.1, -0.045, 0.025]];
    for (const [ex, ey, ez, er] of eyes) { const e = new THREE.Mesh(eyeG, mats.eye); e.position.set(ex * size, ey * size, ez * size); e.scale.setScalar(er * size); this.group.add(e); }
    // chelicerae / fangs
    const chel = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), mats.body);
    for (const s of [1, -1]) { const c = chel.clone(); c.scale.set(0.09 * size, 0.14 * size, 0.07 * size); c.position.set(0.6 * size, -0.03 * size, s * 0.06 * size); this.group.add(c); }
    this.group.traverse(o => { o.castShadow = true; o.receiveShadow = true; });
    this.home = V(x, 0, z);
    this.attackCd = 0;
    this.kind = 'wolf';
  }
  think(dt, player, game) {
    const p = player.pos;
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    const lowEnough = p.y - supportHeight(p.x, p.z) < 6 && player.mode !== 'air';
    const detectR = player.moving ? 48 : 22;
    this.attackCd -= dt; this.timer -= dt;
    if (player.dead) this.state = 'wander';
    switch (this.state) {
      case 'wander':
        if (this.timer <= 0 || this.pos.distanceTo(this.target) < 3) {
          const a = R(0, 6.28), d = R(10, 90);
          this.target.set(this.home.x + Math.cos(a) * d, 0, this.home.z + Math.sin(a) * d);
          this.timer = R(3, 9);
          this.pause = rng() < 0.4 ? R(1, 4) : 0;
        }
        if (this.pause > 0) { this.pause -= dt; this.moveToward(this.target.x, this.target.z, 0, dt); }
        else this.moveToward(this.target.x, this.target.z, 4.5, dt, 2.5);
        if (dist < detectR && lowEnough && !player.dead) { this.state = 'stalk'; game.onThreat(this, 'spotted'); }
        break;
      case 'stalk':
        this.moveToward(p.x, p.z, 7, dt, 3);
        if (dist < 17) { this.state = 'crouch'; this.timer = 0.45; game.onThreat(this, 'charge'); }
        if (dist > 70 || !lowEnough) { this.state = 'lost'; this.timer = R(2, 5); }
        break;
      case 'crouch':
        this.moveToward(p.x, p.z, 0, dt, 6);
        this.bodyY = this.spec.bodyH * 0.6;
        if (this.timer <= 0) { this.state = 'charge'; this.timer = 2.2; this.bodyY = this.spec.bodyH; }
        break;
      case 'charge':
        this.moveToward(p.x, p.z, 32, dt, 5);
        if (dist < 2.0 && lowEnough && this.attackCd <= 0) { game.damage(48, 'wolf spider'); this.attackCd = 2.5; this.state = 'retreat'; this.timer = 2.5; }
        if (this.timer <= 0 || !lowEnough) { this.state = 'lost'; this.timer = R(3, 5); }
        break;
      case 'retreat':
        this.moveToward(this.pos.x - dx, this.pos.z - dz, 6, dt);
        if (this.timer <= 0) { this.state = 'wander'; }
        break;
      case 'lost':
        this.moveToward(p.x, p.z, 0, dt, 2);
        if (this.timer <= 0) { this.state = 'wander'; this.timer = 0; }
        if (dist < 14 && lowEnough) { this.state = 'stalk'; }
        break;
    }
  }
  update(dt, player, game) {
    this.think(dt, player, game);
    this.place();
    this.animateLegs(dt, this.segs);
  }
}

// ---------- Jumping spider ----------
export class JumpingSpider extends Arthropod {
  constructor(scene, x, z, segs, mats, size = 1.1) {
    super(scene, { x, z, size, bodyH: 0.4 * size, stride: 0.6 * size, legR: 0.07 * size, legs: spiderLegs(size).map(l => ({ ...l, len: [l.len[0] * 0.75, l.len[1] * 0.75, l.len[2]] })) });
    this.segs = segs;
    const ceph = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mats.jbody); ceph.scale.set(0.5 * size, 0.33 * size, 0.42 * size); ceph.position.set(0.2 * size, 0.1 * size, 0);
    const abd = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mats.jabd); abd.scale.set(0.5 * size, 0.33 * size, 0.38 * size); abd.position.set(-0.5 * size, 0.1 * size, 0);
    this.group.add(ceph, abd);
    const eyeG = new THREE.SphereGeometry(1, 20, 14);
    for (const [ex, ey, ez, er] of [[0.66, 0.12, 0.1, 0.12], [0.66, 0.12, -0.1, 0.12], [0.62, 0.16, 0.25, 0.06], [0.62, 0.16, -0.25, 0.06], [0.35, 0.36, 0.3, 0.05], [0.35, 0.36, -0.3, 0.05]]) {
      const e = new THREE.Mesh(eyeG, mats.eye); e.position.set(ex * size, ey * size, ez * size); e.scale.setScalar(er * size); this.group.add(e);
    }
    this.group.traverse(o => { o.castShadow = true; });
    this.home = V(x, 0, z); this.kind = 'jumper'; this.jump = null; this.attackCd = 0;
  }
  update(dt, player, game) {
    const p = player.pos;
    const dist = Math.hypot(p.x - this.pos.x, p.z - this.pos.z);
    const dy = Math.abs(p.y - this.pos.y);
    this.timer -= dt; this.attackCd -= dt;
    if (this.jump) {
      const j = this.jump; j.t += dt / j.dur;
      const t = Math.min(1, j.t);
      this.pos.lerpVectors(j.from, j.to, t); this.pos.y += Math.sin(t * Math.PI) * j.h;
      if (t >= 1) {
        this.jump = null; this.pos.y = supportHeight(this.pos.x, this.pos.z);
        if (player.pos.distanceTo(this.pos) < 2.2 && !player.dead) { game.damage(40, 'jumping spider'); this.attackCd = 4; }
        this.state = 'wander'; this.timer = 3;
      }
      this.group.position.copy(this.pos).addScaledVector(this.normal, this.bodyY);
      this.animateLegs(dt, this.segs);
      return;
    }
    if (this.state === 'wander') {
      if (this.timer <= 0) { const a = R(0, 6.28), d = R(5, 40); this.target.set(this.home.x + Math.cos(a) * d, 0, this.home.z + Math.sin(a) * d); this.timer = R(2, 6); }
      this.moveToward(this.target.x, this.target.z, rng() < 0.02 ? 0 : 3, dt, 6);
      if (dist < 28 && dy < 15 && !player.dead && this.attackCd <= 0) { this.state = 'stalk'; game.onThreat(this, 'jumper'); }
    } else if (this.state === 'stalk') {
      this.moveToward(p.x, p.z, dist > 12 ? 2.2 : 0, dt, 3);
      if (dist <= 12 && dy < 8) { this.state = 'crouch'; this.timer = 0.6; game.onThreat(this, 'crouch'); }
      if (dist > 45) this.state = 'wander';
    } else if (this.state === 'crouch') {
      this.moveToward(p.x, p.z, 0, dt, 8);
      this.bodyY = this.spec.bodyH * 0.5;
      if (this.timer <= 0) {
        this.bodyY = this.spec.bodyH;
        const lead = player.vel ? player.vel.clone().multiplyScalar(0.25) : V();
        this.jump = { from: this.pos.clone(), to: p.clone().add(lead), t: 0, dur: 0.35, h: 3 + dist * 0.15 };
        game.onThreat(this, 'leap');
      }
    }
    this.place();
    this.animateLegs(dt, this.segs);
  }
}

// ---------- Ants ----------
function insectLegs(size, spread = 1) {
  const legs = [];
  [[0.18, 0.55], [0.0, 0.0], [-0.14, -0.6]].forEach(([hx, a], i) => {
    for (const side of [1, -1]) {
      legs.push({ hip: [hx * size, -0.02 * size, side * 0.06 * size], rest: [hx * size + Math.sin(a) * 0.55 * size, side * 0.55 * size * spread], len: [0.36 * size, 0.42 * size, 0.18 * size], group: (i + (side > 0 ? 0 : 1)) % 2 });
    }
  });
  return legs;
}
export class Ant extends Arthropod {
  constructor(scene, x, z, segs, mats, size = 0.55) {
    super(scene, { x, z, size, bodyH: 0.22 * size, stride: 0.35 * size, legR: 0.03 * size, legs: insectLegs(size) });
    this.segs = segs;
    const sg = new THREE.SphereGeometry(1, 16, 12);
    const parts = [
      [0.42, 0.06, 0.13, 0.11, 0.11],  // head
      [0.12, 0.04, 0.2, 0.08, 0.07],   // thorax
      [-0.08, 0.04, 0.05, 0.06, 0.05], // petiole
      [-0.35, 0.08, 0.22, 0.17, 0.17], // gaster
    ];
    for (const [px, py, sx, sy, sz] of parts) { const m = new THREE.Mesh(sg, mats.ant); m.position.set(px * size, py * size, 0); m.scale.set(sx * size, sy * size, sz * size); this.group.add(m); }
    // mandibles + antennae
    for (const s of [1, -1]) {
      const md = new THREE.Mesh(sg, mats.ant); md.scale.set(0.07 * size, 0.02 * size, 0.025 * size); md.position.set(0.55 * size, 0.0, s * 0.04 * size); md.rotation.y = s * 0.5; this.group.add(md);
      const an = new THREE.Mesh(new THREE.CylinderGeometry(0.008 * size, 0.012 * size, 0.3 * size, 4), mats.ant); an.position.set(0.5 * size, 0.18 * size, s * 0.06 * size); an.rotation.set(s * 0.4, 0, -0.8); this.group.add(an);
      const an2 = new THREE.Mesh(new THREE.CylinderGeometry(0.01 * size, 0.008 * size, 0.32 * size, 4), mats.ant); an2.position.set(0.7 * size, 0.25 * size, s * 0.12 * size); an2.rotation.set(s * 0.3, 0, 0.9); this.group.add(an2);
    }
    this.group.traverse(o => { o.castShadow = true; });
    this.kind = 'ant'; this.biteCd = 0; this.aggro = 0;
    this.wanderPhase = R(0, 100);
  }
  update(dt, player, game) {
    const p = player.pos;
    const dist = player.pos.distanceTo(this.pos);
    this.timer -= dt; this.biteCd -= dt;
    if (dist < 7 && !player.dead && p.y - this.pos.y < 3) { if (this.aggro <= 0) game.onThreat(this, 'ant'); this.aggro = 6; }
    if (this.aggro > 0 && !player.dead) {
      this.aggro -= dt;
      this.moveToward(p.x, p.z, dist > 30 ? 0 : 10, dt, 8);
      if (dist < 1.1 && this.biteCd <= 0) { game.damage(7, 'ants'); this.biteCd = 0.9; }
      if (Math.hypot(this.pos.x - ANTHILL.x, this.pos.z - ANTHILL.z) > 320) this.aggro = 0;
    } else {
      if (this.timer <= 0) {
        const a = R(0, 6.28), d = R(10, 260);
        this.target.set(ANTHILL.x + Math.cos(a) * d, 0, ANTHILL.z + Math.sin(a) * d);
        this.timer = R(4, 14);
      }
      // ants walk in wiggly paths
      const wig = Math.sin(U.uTime.value * 3 + this.wanderPhase) * 0.8;
      this.heading += wig * dt;
      this.moveToward(this.target.x, this.target.z, 7, dt, 3);
    }
    this.place();
    this.animateLegs(dt, this.segs);
  }
}

// ---------- ambient: butterflies ----------
function butterflyMaterial(hue) {
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.7, alphaTest: 0.5 });
  return patchMaterial(m, {
    key: 'bfly', translucency: 0.6, transTint: 'vec3(1.2,1.0,0.6)',
    vertex: { head: 'varying vec2 vWu;', position: '#include <begin_vertex>\n vWu = uv;' },
    frag: {
      head: 'varying vec2 vWu;',
      color: `
        vec2 q = vWu; // x: 0 body..1 tip, y: 0 rear..1 front
        float fw = smoothstep(1.0, 0.92, length((q - vec2(0.0,0.55))*vec2(0.95,1.3)));
        float hw = smoothstep(1.0, 0.9, length((q - vec2(0.0,0.2))*vec2(1.35,1.6)));
        if(max(fw,hw) < 0.5) discard;
        vec3 base = ${hue};
        vec3 c = base * (0.8 + 0.2*vnoise(q*30.0));
        float edge = smoothstep(0.75, 0.95, length((q - vec2(0.0,0.5))*vec2(1.0,1.15)));
        c = mix(c, vec3(0.06,0.04,0.03), edge);
        float spot = smoothstep(0.09, 0.06, length(q - vec2(0.62, 0.72)));
        float spotIn = smoothstep(0.03, 0.02, length(q - vec2(0.62, 0.72)));
        c = mix(c, vec3(0.02), spot); c = mix(c, vec3(0.95), spotIn);
        float veins = smoothstep(0.02, 0.0, abs(fract(atan(q.y-0.1, q.x)*5.0)-0.5)*0.2);
        c *= 1.0 - veins*0.35;
        diffuseColor.rgb = c;`,
    },
  });
}
export class Butterfly {
  constructor(scene, hue) {
    const wing = new THREE.PlaneGeometry(3.2, 3.6, 4, 4); wing.translate(1.6, 0, 0);
    wing.rotateX(-Math.PI / 2);
    const mat = butterflyMaterial(hue);
    this.g = new THREE.Group();
    this.l = new THREE.Mesh(wing, mat); this.r = new THREE.Mesh(wing, mat); this.r.scale.x = -1;
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 2.2, 4, 8), new THREE.MeshStandardMaterial({ color: 0x1a120c, roughness: 0.9 }));
    body.rotation.x = Math.PI / 2;
    this.g.add(this.l, this.r, body);
    this.g.traverse(o => { o.castShadow = true; });
    scene.add(this.g);
    this.c = V(SPAWN.x + R(-500, 500), 0, SPAWN.z + R(-500, 500));
    this.ph = R(0, 100); this.p = this.c.clone(); this.prev = this.p.clone();
  }
  update(dt, t) {
    const ph = this.ph + t * 0.18;
    this.p.set(this.c.x + Math.sin(ph) * 180 + Math.sin(ph * 2.3) * 60, 0, this.c.z + Math.cos(ph * 0.8) * 160 + Math.sin(ph * 1.7) * 50);
    this.p.y = baseHeight(this.p.x, this.p.z) + 55 + Math.sin(ph * 3.1) * 25 + Math.sin(t * 2.4 + this.ph) * 4;
    this.g.position.copy(this.p);
    const d = V().subVectors(this.p, this.prev);
    if (d.lengthSq() > 1e-6) this.g.rotation.y = Math.atan2(-d.z, d.x) - Math.PI / 2;
    this.prev.copy(this.p);
    const flap = Math.sin(t * 13 + this.ph) * 0.9 + 0.2;
    this.l.rotation.z = flap; this.r.rotation.z = -flap;
  }
}

// ---------- ambient: bees ----------
export class Bee {
  constructor(scene, mats) {
    this.g = new THREE.Group();
    const sg = new THREE.SphereGeometry(1, 16, 12);
    const body = new THREE.Mesh(sg, mats.bee); body.scale.set(0.9, 0.7, 0.7);
    const head = new THREE.Mesh(sg, mats.beeDark); head.scale.set(0.45, 0.45, 0.45); head.position.x = 1.0;
    const wingM = new THREE.MeshStandardMaterial({ color: 0xcfd8e0, transparent: true, opacity: 0.25, roughness: 0.1, side: THREE.DoubleSide, depthWrite: false });
    this.wl = new THREE.Mesh(new THREE.CircleGeometry(0.8, 12), wingM); this.wl.rotation.x = -Math.PI / 2; this.wl.position.set(0.2, 0.6, 0.6);
    this.wr = this.wl.clone(); this.wr.position.z = -0.6;
    this.g.add(body, head, this.wl, this.wr);
    body.castShadow = head.castShadow = true;
    this.g.scale.setScalar(1.2);
    scene.add(this.g);
    this.p = V(); this.from = V(); this.to = V(); this.t = 1; this.hover = 0; this.ph = R(0, 10);
    this.pickTarget(true);
  }
  pickTarget(first) {
    this.from.copy(first ? V(SPAWN.x + R(-400, 400), 60, SPAWN.z + R(-400, 400)) : this.p);
    const x = SPAWN.x + R(-700, 700), z = SPAWN.z + R(-700, 700);
    this.to.set(x, baseHeight(x, z) + R(25, 60), z);
    this.t = 0; this.dur = this.from.distanceTo(this.to) / R(60, 110); this.hover = R(1, 4);
  }
  update(dt, t) {
    if (this.t < 1) {
      this.t = Math.min(1, this.t + dt / this.dur);
      const s = this.t * this.t * (3 - 2 * this.t);
      this.p.lerpVectors(this.from, this.to, s);
      this.p.y += Math.sin(this.t * Math.PI) * 40;
    } else {
      this.hover -= dt;
      this.p.x += Math.sin(t * 3 + this.ph) * dt * 4; this.p.y += Math.sin(t * 5.3 + this.ph) * dt * 3;
      if (this.hover <= 0) this.pickTarget();
    }
    this.g.position.copy(this.p);
    const d = V().subVectors(this.to, this.from);
    this.g.rotation.y = Math.atan2(-d.z, d.x);
    const f = Math.sin(t * 190) * 0.6;
    this.wl.rotation.z = f; this.wr.rotation.z = -f;
  }
}

// ---------- bird: flies over, may dive at exposed player ----------
export class Bird {
  constructor(scene) {
    const m = new THREE.MeshStandardMaterial({ color: 0x3a2e24, roughness: 0.85 });
    this.g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), m); body.scale.set(7, 4, 4);
    const head = new THREE.Mesh(new THREE.SphereGeometry(2.8, 12, 10), m); head.position.set(7, 2, 0);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.8, 3, 8), new THREE.MeshStandardMaterial({ color: 0x222018 })); beak.rotation.z = -Math.PI / 2; beak.position.set(10.5, 1.6, 0);
    const wg = new THREE.PlaneGeometry(8, 16, 2, 4); wg.translate(0, 8, 0); wg.rotateX(-Math.PI / 2);
    const wm = new THREE.MeshStandardMaterial({ color: 0x4a3a2a, side: THREE.DoubleSide, roughness: 0.9 });
    this.wl = new THREE.Mesh(wg, wm); this.wr = new THREE.Mesh(wg, wm); this.wr.scale.z = -1;
    const tail = new THREE.Mesh(new THREE.PlaneGeometry(8, 5), wm); tail.rotation.x = -Math.PI / 2; tail.position.set(-9, 0.5, 0);
    this.g.add(body, head, beak, this.wl, this.wr, tail);
    this.g.traverse(o => { o.castShadow = true; });
    this.g.visible = false;
    scene.add(this.g);
    this.cool = R(40, 70); this.active = false;
  }
  update(dt, t, player, game) {
    if (!this.active) {
      this.cool -= dt;
      if (this.cool <= 0) {
        this.active = true; this.t = 0;
        const a = R(0, 6.28);
        const P = player.pos;
        this.from = V(P.x + Math.cos(a) * 1600, P.y + 380, P.z + Math.sin(a) * 1600);
        this.to = V(P.x - Math.cos(a) * 1600, P.y + 320, P.z - Math.sin(a) * 1600);
        this.dive = false; this.g.visible = true; game.onBird('pass');
      }
      return;
    }
    this.t += dt / 9;
    const P = player.pos;
    let pos = V().lerpVectors(this.from, this.to, this.t);
    pos.y += Math.sin(this.t * Math.PI) * 60;
    // dive if exposed near the middle of pass
    if (!this.dive && this.t > 0.38 && this.t < 0.45 && player.exposed && !player.dead) { this.dive = true; this.diveT = 0; this.diveFrom = pos.clone(); game.onBird('dive'); }
    if (this.dive) {
      this.diveT += dt / 1.6;
      const k = Math.min(1, this.diveT);
      const tgt = P.clone().add(V(0, 2, 0));
      const mid = this.diveFrom.clone().lerp(tgt, k);
      mid.y += Math.sin(k * Math.PI) * -30;
      pos = mid;
      if (k >= 1) {
        if (player.exposed && player.pos.distanceTo(tgt) < 10 && !player.dead) game.damage(100, 'a bird');
        this.dive = false; this.from = pos.clone(); this.to = V(pos.x + 1600, pos.y + 500, pos.z + 900); this.t = 0.5;
      }
    }
    const d = V().subVectors(pos, this.g.position);
    this.g.position.copy(pos);
    if (d.lengthSq() > 1e-6) { this.g.rotation.y = Math.atan2(-d.z, d.x); this.g.rotation.z = Math.atan2(d.y, Math.hypot(d.x, d.z)) * 0.5; }
    const flap = Math.sin(t * 16) * 0.8;
    this.wl.rotation.x = flap; this.wr.rotation.x = -flap;
    if (this.t >= 1) { this.active = false; this.g.visible = false; this.cool = R(55, 110); }
  }
}

// ---------- spawning all creatures ----------
export class Creatures {
  constructor(scene) {
    const mats = {
      body: chitin(0x4a3524, { key: 'sp', rough: 0.75, clear: 0.1, sheen: 1, hair: 0.9, pattern: `
        float stripe = smoothstep(0.08, 0.03, abs(vObj.z)) ;
        diffuseColor.rgb = mix(vec3(0.16,0.11,0.07), vec3(0.55,0.42,0.28), stripe) * (0.7 + 0.5*vnoise3(vObj*20.0));` }),
      abdomen: chitin(0x3a2a1c, { key: 'spa', rough: 0.8, clear: 0.05, sheen: 1, hair: 1.0, pattern: `
        float chev = smoothstep(0.1, 0.0, abs(abs(vObj.z)*1.2 - fract(vObj.x*2.5)*0.4));
        diffuseColor.rgb = mix(vec3(0.12,0.08,0.05), vec3(0.42,0.32,0.2), chev*step(0.3, vObj.y + 0.6)) * (0.7 + 0.5*vnoise3(vObj*25.0));` }),
      leg: chitin(0x3d2b1c, { key: 'spl', rough: 0.7, clear: 0.1, sheen: 1, hair: 0.8, pattern: `diffuseColor.rgb = mix(vec3(0.1,0.07,0.05), vec3(0.45,0.34,0.22), step(0.5, fract(vObj.y*3.0))) * (0.8+0.3*vnoise3(vObj*30.0));` }),
      eye: new THREE.MeshPhysicalMaterial({ color: 0x050505, roughness: 0.05, clearcoat: 1, metalness: 0.2 }),
      jbody: chitin(0x111111, { key: 'jb', rough: 0.6, sheen: 1, hair: 1.0, pattern: `diffuseColor.rgb = vec3(0.04) + vec3(0.9)*step(0.82, vnoise3(vObj*6.0));` }),
      jabd: chitin(0x111111, { key: 'ja', rough: 0.6, sheen: 1, hair: 1.0, pattern: `diffuseColor.rgb = vec3(0.04) + vec3(0.85,0.75,0.6)*smoothstep(0.08,0.03,abs(length(vObj.xz*vec2(1.0,1.4))-0.35));` }),
      ant: chitin(0x140c08, { key: 'ant', rough: 0.3, clear: 1.0, pattern: `diffuseColor.rgb = vec3(0.06,0.035,0.025) * (0.8+0.4*vnoise3(vObj*40.0));` }),
      bee: chitin(0xd09020, { key: 'bee', rough: 0.9, clear: 0, sheen: 1, sheenColor: 0xffd070, hair: 1.2, pattern: `diffuseColor.rgb = mix(vec3(0.85,0.6,0.08), vec3(0.03), step(0.5, fract(vObj.x*1.6+0.2)));` }),
      beeDark: chitin(0x111111, { key: 'bd', rough: 0.8, hair: 1.0 }),
    };
    this.mats = mats;
    this.spSegs = new LegSegs(scene, mats.leg, 8 * 3 * 8);
    this.jSegs = new LegSegs(scene, mats.jbody, 8 * 3 * 4);
    this.antSegs = new LegSegs(scene, mats.ant, 6 * 3 * 40);
    this.list = [];
    const wolfSpots = [[-260, -220], [380, 120], [-420, 300], [120, -480], [700, -500], [-800, -50], [650, 520]];
    for (const [x, z] of wolfSpots) this.list.push(new WolfSpider(scene, SPAWN.x + x, SPAWN.z + z, this.spSegs, mats, R(1.8, 2.6)));
    for (const [x, z] of [[-60, 120], [180, -90], [-330, 60], [560, 200]]) this.list.push(new JumpingSpider(scene, SPAWN.x + x, SPAWN.z + z, this.jSegs, mats, R(0.9, 1.2)));
    for (let i = 0; i < 34; i++) { const a = R(0, 6.28), d = R(5, 120); this.list.push(new Ant(scene, ANTHILL.x + Math.cos(a) * d, ANTHILL.z + Math.sin(a) * d, this.antSegs, mats)); }
    this.ambient = [];
    const hues = ['vec3(0.75,0.38,0.08)', 'vec3(0.85,0.85,0.8)', 'vec3(0.4,0.25,0.12)', 'vec3(0.9,0.7,0.1)'];
    for (let i = 0; i < 6; i++) this.ambient.push(new Butterfly(scene, hues[i % 4]));
    for (let i = 0; i < 4; i++) this.ambient.push(new Bee(scene, mats));
    this.bird = new Bird(scene);
  }
  update(dt, t, player, game, camPos) {
    this.spSegs.begin(); this.jSegs.begin(); this.antSegs.begin();
    for (const c of this.list) {
      const d = c.pos.distanceTo(camPos);
      c.group.visible = d < 900;
      if (d > 1200 && c.kind !== 'ant') { continue; }  // far creatures sleep
      if (d > 1200) continue;
      c.update(dt, player, game);
    }
    this.spSegs.end(); this.jSegs.end(); this.antSegs.end();
    for (const a of this.ambient) a.update(dt, t);
    this.bird.update(dt, t, player, game);
  }
  nearestThreat(p) {
    let best = 1e9, who = null;
    for (const c of this.list) { const d = c.pos.distanceTo(p); if (d < best && c.kind !== 'ant') { best = d; who = c; } }
    return { d: best, who };
  }
  nearestAntDist(p) { let best = 1e9; for (const c of this.list) if (c.kind === 'ant') best = Math.min(best, c.pos.distanceTo(p)); return best; }
}
