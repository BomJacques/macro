// @ts-nocheck
// Ground fauna: wolf spiders (ambush predators) and the ants of the anthill.
// Bodies are procedural meshes; every leg segment of a species is one instanced draw, posed each frame
// with two-bone IK and an alternating-tripod (insects) or alternating-tetrapod (spiders) gait.
import * as THREE from 'three/webgpu';
import { QUALITY } from '../../render/quality';
import { vec3, float, mix, smoothstep, abs, fract, positionLocal, step } from 'three/tsl';
import { supportHeight, supportNormal, resolveBlockers, baseHeight, POND, ANTHILL, SPAWN } from '../world';
import { n01, bumpFromHeight } from '../terrain';
import { stalks, foods } from '../flora';
import { mulberry32, clamp } from '../../core/noise';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const rng = mulberry32(777);
const R = (a: number, b: number) => a + (b - a) * rng();
const UP = V(0, 1, 0);
const tv = [V(), V(), V(), V(), V(), V(), V()];

// ---------------------------------------------------------------- materials
function chitin({ rough = 0.4, clear = 0.5, sheen = 0, hair = 0, color }: any) {
  const m = new THREE.MeshPhysicalNodeMaterial({ roughness: rough, clearcoat: clear, clearcoatRoughness: 0.3, sheen, sheenRoughness: 0.5 });
  m.sheenColor = new THREE.Color(0.42, 0.3, 0.18);   // warm brown setae, not grey felt
  const p = positionLocal;
  m.colorNode = color(p);
  // setae: short hairs read as a fine, matte, directional bump
  if (hair) m.normalNode = bumpFromHeight(n01(p.mul(vec3(140, 140, 40))).mul(hair * 0.004), 1.0);
  return m;
}
const M = {
  // wolf spider: cryptic browns, pale median band on the carapace, chevrons on the abdomen, banded legs
  ceph: () => chitin({ rough: 0.7, clear: 0.1, sheen: 0.35, hair: 1, color: (p) => {
    const band = smoothstep(0.32, 0.12, abs(p.z));
    return mix(vec3(0.075, 0.045, 0.022), vec3(0.36, 0.25, 0.13), band).mul(n01(p.mul(9)).mul(0.5).add(0.75));
  } }),
  abd: () => chitin({ rough: 0.75, clear: 0.06, sheen: 0.4, hair: 1.2, color: (p) => {
    const chev = smoothstep(0.12, 0.0, abs(abs(p.z).mul(1.1).sub(fract(p.x.mul(1.6)).mul(0.45))));
    const top = smoothstep(-0.2, 0.4, p.y);
    return mix(vec3(0.06, 0.038, 0.02), vec3(0.32, 0.22, 0.12), chev.mul(top)).mul(n01(p.mul(14)).mul(0.5).add(0.72));
  } }),
  // soft, mottled annulations rather than hard zebra bands
  spLeg: () => chitin({ rough: 0.7, clear: 0.1, sheen: 0.3, hair: 0.8, color: (p) =>
    mix(vec3(0.07, 0.045, 0.024), vec3(0.26, 0.18, 0.1), smoothstep(0.35, 0.75, fract(p.y.mul(2.2))).mul(smoothstep(1.0, 0.8, fract(p.y.mul(2.2))))).mul(n01(p.mul(20)).mul(0.35).add(0.78)) }),
  // jet-black lenses: a dark base with a tight highlight; low env so they don't mirror the blue sky
  eye: () => { const m = new THREE.MeshPhysicalNodeMaterial({ color: 0x030201, roughness: 0.18, specularIntensity: 0.5 });
    m.specularColorNode = vec3(0.5, 0.36, 0.22); return m; },   // warm-tinted reflections: no blue sky marbles
  // black garden ant: glossy, slightly red-brown in the light
  ant: () => chitin({ rough: 0.28, clear: 1.0, color: (p) => vec3(0.05, 0.03, 0.022).mul(n01(p.mul(30)).mul(0.35).add(0.82)) }),
};

// ---------------------------------------------------------------- instanced legs
class LegSegs {
  mesh: THREE.InstancedMesh; n = 0;
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private s = V(); private d = V();
  constructor(scene, mat, cap, rTop = 0.7) {
    const g = new THREE.CylinderGeometry(rTop, 1, 1, 6, 1); g.translate(0, 0.5, 0);
    this.mesh = new THREE.InstancedMesh(g, mat, cap);
    this.mesh.castShadow = true; this.mesh.receiveShadow = true; this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
  begin() { this.n = 0; }
  seg(a, b, r) {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    this.d.subVectors(b, a); const L = this.d.length() || 1e-4;
    this.q.setFromUnitVectors(UP, this.d.multiplyScalar(1 / L));
    this.m4.compose(a, this.q, this.s.set(r, L, r));
    this.mesh.setMatrixAt(this.n++, this.m4);
  }
  end() { this.mesh.count = this.n; this.mesh.instanceMatrix.needsUpdate = true; }
}

// ---------------------------------------------------------------- base arthropod
const inPond = (x, z) => baseHeight(x, z) < POND.y + 0.3 && Math.hypot(x - POND.x, z - POND.z) < POND.r * 1.4;

class Arthropod {
  group = new THREE.Group(); pos = V(); heading = R(0, 6.28); speed = 0; normal = V(0, 1, 0);
  legs: any[]; bodyY: number; state = 'wander'; timer = 0; target = V(); kind = '';
  private _n = V(); private _m = new THREE.Matrix4();
  constructor(scene, public spec, x, z) {
    scene.add(this.group);
    this.pos.set(x, supportHeight(x, z), z); this.target.set(x, 0, z);
    this.bodyY = spec.bodyH;
    this.legs = spec.legs.map(l => ({ ...l, foot: V(), stepping: false, from: V(), to: V(), t: 0 }));
    this.place();
    for (const l of this.legs) this.restWorld(l, l.foot);
  }
  restWorld(l, out) {
    out.set(l.rest[0], 0, l.rest[1]).applyQuaternion(this.group.quaternion).add(this.group.position);
    out.y = supportHeight(out.x, out.z);
    return out;
  }
  place() {
    const p = this.pos, fwd = tv[0].set(Math.cos(this.heading), 0, Math.sin(this.heading));
    supportNormal(p.x, p.z, this._n, this.spec.size * 0.5);
    this.normal.lerp(this._n, 0.15).normalize();
    const right = tv[1].crossVectors(fwd, this.normal).normalize();
    const f2 = tv[2].crossVectors(this.normal, right).normalize();
    this._m.makeBasis(f2, this.normal, right.negate());
    this.group.quaternion.setFromRotationMatrix(this._m);
    this.group.position.copy(p).addScaledVector(this.normal, this.bodyY);
  }
  moveToward(tx, tz, speed, dt, turnRate = 4) {
    const want = Math.atan2(tz - this.pos.z, tx - this.pos.x);
    let d = want - this.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
    this.heading += clamp(d, -turnRate * dt, turnRate * dt);
    this.speed += (speed - this.speed) * Math.min(1, dt * 6);
    const nx = this.pos.x + Math.cos(this.heading) * this.speed * dt, nz = this.pos.z + Math.sin(this.heading) * this.speed * dt;
    if (inPond(nx, nz)) { this.heading += 2; return; }
    this.pos.x = nx; this.pos.z = nz;
    resolveBlockers(this.pos, this.spec.size * 0.45);
    const gy = supportHeight(this.pos.x, this.pos.z);
    this.pos.y += (gy - this.pos.y) * Math.min(1, dt * 15);
  }
  animateLegs(dt, segs) {
    const sp = this.spec;
    const stepDur = clamp(sp.stride / Math.max(this.speed, 0.5) * 0.35, 0.04, 0.25);
    const stepping = [0, 0];
    for (const l of this.legs) if (l.stepping) stepping[l.group]++;
    const q = this.group.quaternion, gp = this.group.position;
    for (const l of this.legs) {
      if (l.stepping) {
        l.t += dt / stepDur;
        if (l.t >= 1) { l.stepping = false; l.foot.copy(l.to); }
        else { l.foot.lerpVectors(l.from, l.to, l.t); l.foot.y += Math.sin(l.t * Math.PI) * sp.stride * 0.35; }
      } else {
        const tmp = this.restWorld(l, tv[3]);
        tmp.x += Math.cos(this.heading) * this.speed * stepDur * 0.8;
        tmp.z += Math.sin(this.heading) * this.speed * stepDur * 0.8;
        if (tmp.distanceTo(l.foot) > sp.stride * 0.55 && stepping[1 - l.group] === 0) {
          l.stepping = true; l.t = 0; l.from.copy(l.foot); l.to.copy(tmp); l.to.y = supportHeight(tmp.x, tmp.z);
          stepping[l.group]++;
        }
      }
      // two-bone IK: hip -> knee (raised along the body normal) -> foot
      const hip = tv[4].set(l.hip[0], l.hip[1], l.hip[2]).applyQuaternion(q).add(gp);
      const a = l.len[0], b = l.len[1];
      const dv = tv[5].subVectors(l.foot, hip);
      const d = clamp(dv.length(), Math.abs(a - b) + 0.01, a + b - 0.01);
      const dir = dv.normalize();
      const along = (a * a - b * b + d * d) / (2 * d);
      const hgt = Math.sqrt(Math.max(0, a * a - along * along));
      const upP = tv[6].copy(this.normal).addScaledVector(dir, -this.normal.dot(dir)).normalize();
      const knee = upP.multiplyScalar(hgt).add(tv[0].copy(hip).addScaledVector(dir, along));
      const foot = tv[1].copy(hip).addScaledVector(dir, d);
      segs.seg(hip, knee, sp.legR);
      segs.seg(knee, foot, sp.legR * 0.7);
      if (l.len[2]) { const tip = tv[2].copy(foot).addScaledVector(dir, l.len[2] * 0.6); tip.y = Math.min(tip.y, l.foot.y + 0.03); segs.seg(foot, tip, sp.legR * 0.45); }
    }
  }
}

// ---------------------------------------------------------------- wolf spider
function spiderLegs(size) {
  const legs = [];
  [0.55, 0.2, -0.25, -0.65].forEach((a, i) => {
    for (const side of [1, -1]) {
      const hx = 0.3 * size * Math.cos(a) - 0.1 * size, hz = side * 0.22 * size;
      const reach = (i === 0 || i === 3 ? 1.35 : 1.1) * size;
      const k = i === 3 ? 1.15 : 1;
      legs.push({ hip: [hx + 0.05 * size, 0, hz], rest: [hx + Math.cos(a) * reach * k, side * Math.abs(Math.sin(a)) * reach * 0.9 + side * reach * 0.45],
        len: [0.62 * size * k, 0.7 * size * k, 0.3 * size], group: (i + (side > 0 ? 0 : 1)) % 2 });
    }
  });
  return legs;
}

export class WolfSpider extends Arthropod {
  home = V(); attackCd = 0; pause = 0; kind = 'wolf spider';
  constructor(scene, x, z, public segs, mats, size = 2.2) {
    super(scene, { size, bodyH: 0.42 * size, stride: 0.9 * size, legR: 0.055 * size, legs: spiderLegs(size) }, x, z);
    const sg = new THREE.SphereGeometry(1, 28, 18);
    const ceph = new THREE.Mesh(sg, mats.ceph); ceph.scale.set(0.42 * size, 0.24 * size, 0.33 * size); ceph.position.set(0.18 * size, 0.06 * size, 0);
    const abd = new THREE.Mesh(sg, mats.abd); abd.scale.set(0.55 * size, 0.36 * size, 0.4 * size); abd.position.set(-0.55 * size, 0.12 * size, 0);
    this.group.add(ceph, abd);
    // eight eyes: two big forward-facing (the ones that catch the light), a row of small ones below
    const eg = new THREE.SphereGeometry(1, 14, 10);
    for (const [ex, ey, ez, er] of [[0.58, 0.18, 0.07, 0.065], [0.58, 0.18, -0.07, 0.065], [0.5, 0.27, 0.11, 0.05], [0.5, 0.27, -0.11, 0.05], [0.6, 0.1, 0.13, 0.03], [0.6, 0.1, -0.13, 0.03], [0.61, 0.1, 0.045, 0.025], [0.61, 0.1, -0.045, 0.025]]) {
      const e = new THREE.Mesh(eg, mats.eye); e.position.set((ex - er * 0.35) * size, ey * size, ez * size); e.scale.setScalar(er * size * 0.72); this.group.add(e);   // half sunk into the carapace
    }
    for (const s of [1, -1]) {   // chelicerae and palps
      const c = new THREE.Mesh(sg, mats.ceph); c.scale.set(0.09 * size, 0.14 * size, 0.07 * size); c.position.set(0.6 * size, -0.03 * size, s * 0.06 * size); this.group.add(c);
      const pl = new THREE.Mesh(sg, mats.ceph); pl.scale.set(0.16 * size, 0.05 * size, 0.05 * size); pl.position.set(0.66 * size, 0.0, s * 0.13 * size); pl.rotation.y = -s * 0.5; this.group.add(pl);
    }
    this.group.traverse(o => { o.castShadow = true; o.receiveShadow = true; });
    this.home.set(x, 0, z);
  }
  /** Can this spider reach the player? Spiders hunt on the ground; a bug on a stem or in the air is safe. */
  reachable(pl) { return !pl.dead && pl.mode === 'ground' && pl.pos.y - supportHeight(pl.pos.x, pl.pos.z) < 2; }
  update(dt, pl, game) {
    const p = pl.pos, dx = p.x - this.pos.x, dz = p.z - this.pos.z, dist = Math.hypot(dx, dz);
    const ok = this.reachable(pl);
    // a moving bug is seen from much further; vibration through the ground
    const detectR = pl.speed > 1 ? 45 : 18;
    this.attackCd -= dt; this.timer -= dt;
    switch (this.state) {
      case 'wander':
        if (this.timer <= 0 || Math.hypot(this.target.x - this.pos.x, this.target.z - this.pos.z) < 3) {
          const a = R(0, 6.28), d = R(10, 90);
          this.target.set(this.home.x + Math.cos(a) * d, 0, this.home.z + Math.sin(a) * d);
          this.timer = R(3, 9); this.pause = rng() < 0.45 ? R(1, 5) : 0;
        }
        if (this.pause > 0) { this.pause -= dt; this.moveToward(this.target.x, this.target.z, 0, dt); }
        else this.moveToward(this.target.x, this.target.z, 4.5, dt, 2.5);
        if (dist < detectR && ok) { this.state = 'stalk'; game.threat(this, 'spotted'); }
        break;
      case 'stalk':   // slow, low approach
        this.bodyY += (this.spec.bodyH * 0.8 - this.bodyY) * Math.min(1, dt * 4);
        this.moveToward(p.x, p.z, 6, dt, 3);
        if (dist < 14 && ok) { this.state = 'crouch'; this.timer = 0.5; game.threat(this, 'crouch'); }
        if (dist > 70 || !ok) { this.state = 'lost'; this.timer = R(2, 5); }
        break;
      case 'crouch':
        this.moveToward(p.x, p.z, 0, dt, 6);
        this.bodyY += (this.spec.bodyH * 0.55 - this.bodyY) * Math.min(1, dt * 10);
        if (this.timer <= 0) { this.state = 'charge'; this.timer = 1.8; game.threat(this, 'charge'); }
        break;
      case 'charge':
        this.bodyY += (this.spec.bodyH - this.bodyY) * Math.min(1, dt * 10);
        this.moveToward(p.x, p.z, 34, dt, 6);
        if (dist < this.spec.size * 0.85 && ok && this.attackCd <= 0) { game.hurt(46, 'a wolf spider'); this.attackCd = 2.5; this.state = 'retreat'; this.timer = 2.0; }
        if (this.timer <= 0 || !ok) { this.state = 'lost'; this.timer = R(3, 5); }
        break;
      case 'retreat':
        this.moveToward(this.pos.x - dx, this.pos.z - dz, 6, dt);
        if (this.timer <= 0) this.state = 'wander';
        break;
      case 'lost':
        this.bodyY += (this.spec.bodyH - this.bodyY) * Math.min(1, dt * 4);
        this.moveToward(p.x, p.z, 0, dt, 2);
        if (this.timer <= 0) { this.state = 'wander'; this.timer = 0; }
        if (dist < 12 && ok) this.state = 'stalk';
        break;
    }
    this.place();
    this.animateLegs(dt, this.segs);
  }
}

// ---------------------------------------------------------------- ants
function insectLegs(size) {
  const legs = [];
  [[0.18, 0.55], [0.0, 0.0], [-0.14, -0.6]].forEach(([hx, a], i) => {
    for (const side of [1, -1]) legs.push({ hip: [hx * size, -0.02 * size, side * 0.06 * size], rest: [hx * size + Math.sin(a) * 0.55 * size, side * 0.55 * size],
      len: [0.36 * size, 0.42 * size, 0.18 * size], group: (i + (side > 0 ? 0 : 1)) % 2 });
  });
  return legs;
}

/** Aphid colonies near the anthill: ants farm them for honeydew and defend them. */
const colonies: THREE.Vector3[] = [];

export class Ant extends Arthropod {
  biteCd = 0; aggro = 0; wig = R(0, 100); kind = 'ants';
  constructor(scene, x, z, public segs, mats, size = 0.6) {
    super(scene, { size, bodyH: 0.22 * size, stride: 0.35 * size, legR: 0.03 * size, legs: insectLegs(size) }, x, z);
    const sg = new THREE.SphereGeometry(1, 14, 10);
    for (const [px, py, sx, sy, sz] of [[0.42, 0.06, 0.13, 0.11, 0.11], [0.12, 0.04, 0.2, 0.08, 0.07], [-0.08, 0.04, 0.05, 0.06, 0.05], [-0.35, 0.08, 0.22, 0.17, 0.17]]) {
      const m = new THREE.Mesh(sg, mats.ant); m.position.set(px * size, py * size, 0); m.scale.set(sx * size, sy * size, sz * size); this.group.add(m);
    }
    for (const s of [1, -1]) {
      const md = new THREE.Mesh(sg, mats.ant); md.scale.set(0.07 * size, 0.02 * size, 0.025 * size); md.position.set(0.55 * size, 0, s * 0.04 * size); md.rotation.y = s * 0.5; this.group.add(md);
      const an = new THREE.Mesh(new THREE.CylinderGeometry(0.008 * size, 0.012 * size, 0.3 * size, 4), mats.ant); an.position.set(0.5 * size, 0.18 * size, s * 0.06 * size); an.rotation.set(s * 0.4, 0, -0.8); this.group.add(an);
      const an2 = new THREE.Mesh(new THREE.CylinderGeometry(0.01 * size, 0.008 * size, 0.32 * size, 4), mats.ant); an2.position.set(0.7 * size, 0.25 * size, s * 0.12 * size); an2.rotation.set(s * 0.3, 0, 0.9); this.group.add(an2);
    }
    this.group.traverse(o => { o.castShadow = true; });
  }
  update(dt, pl, game, t) {
    const p = pl.pos, dist = p.distanceTo(this.pos);
    this.timer -= dt; this.biteCd -= dt;
    const onGround = pl.mode === 'ground' || (pl.mode === 'climb' && p.y - this.pos.y < 4);
    if (dist < 6 && !pl.dead && onGround) { if (this.aggro <= 0) game.threat(this, 'ant'); this.aggro = 6; }
    if (this.aggro > 0 && !pl.dead) {
      this.aggro -= dt;
      this.moveToward(p.x, p.z, dist > 30 ? 0 : 9, dt, 8);
      if (dist < 0.9 && this.biteCd <= 0) { game.hurt(6, 'ants'); this.biteCd = 0.9; }
      if (Math.hypot(this.pos.x - ANTHILL.x, this.pos.z - ANTHILL.z) > 450) this.aggro = 0;
    } else {
      if (this.timer <= 0) {
        // half the colony forages at random, half commutes to the aphid "farms"
        if (colonies.length && rng() < 0.5) { const c = colonies[Math.floor(rng() * colonies.length)]; this.target.set(c.x + R(-3, 3), 0, c.z + R(-3, 3)); }
        else { const a = R(0, 6.28), d = R(10, 260); this.target.set(ANTHILL.x + Math.cos(a) * d, 0, ANTHILL.z + Math.sin(a) * d); }
        this.timer = R(5, 16);
      }
      this.heading += Math.sin(t * 3 + this.wig) * 0.8 * dt;   // the wiggly ant walk
      const near = Math.hypot(this.target.x - this.pos.x, this.target.z - this.pos.z) < 3;
      this.moveToward(this.target.x, this.target.z, near ? 1.5 : 7, dt, 3);
    }
    this.place();
    this.animateLegs(dt, this.segs);
  }
}

// ---------------------------------------------------------------- spawner
export interface Game { hurt(amount: number, cause: string): void; threat(c: any, what: string): void; }

export class Creatures {
  list: any[] = []; spSegs: LegSegs; antSegs: LegSegs; time = 0;
  /** Dev: freeze all creature AI (legs still drawn) for staged screenshots. */
  paused = false;
  constructor(scene: THREE.Scene) {
    const mats = { ceph: M.ceph(), abd: M.abd(), eye: M.eye(), ant: M.ant() };
    this.spSegs = new LegSegs(scene, M.spLeg(), 8 * 3 * 8);
    this.antSegs = new LegSegs(scene, mats.ant, 6 * 3 * 40);
    // wolf spiders keep 2.5 m+ from the spawn point so the first minute is calm
    for (const [x, z] of [[-280, -240], [400, 160], [-440, 320], [140, -520], [720, -540], [-820, -60]]) {
      this.list.push(new WolfSpider(scene, SPAWN.x + x, SPAWN.z + z, this.spSegs, mats, R(1.9, 2.6)));
    }
    for (const st of stalks) if (Math.hypot(st.pts[0].x - ANTHILL.x, st.pts[0].z - ANTHILL.z) < 600 && foods.some(f => f.kind === 'aphid' && f.p.distanceTo(st.pts[0]) < 30)) colonies.push(st.pts[0].clone());
    for (let i = 0; i < 36; i++) { const a = R(0, 6.28), d = R(5, 140); this.list.push(new Ant(scene, ANTHILL.x + Math.cos(a) * d, ANTHILL.z + Math.sin(a) * d, this.antSegs, mats)); }
  }
  update(dt: number, player: any, game: Game, camPos: THREE.Vector3) {
    if (this.paused) dt = 0;
    this.time += dt;
    this.spSegs.begin(); this.antSegs.begin();
    for (const c of this.list) {
      const d = c.pos.distanceTo(camPos);
      // a 1 cm ant is sub-pixel well before a 3 cm spider; each visible creature is ~10 draws (x shadow cascades)
      c.group.visible = d < (c instanceof Ant ? 500 : 1000) * QUALITY.drawDist;
      if (d > 1400) continue;   // far creatures sleep (and their legs aren't drawn)
      c.update(dt, player, game, this.time);
    }
    this.spSegs.end(); this.antSegs.end();
  }
  /** Distance to the nearest stalking/charging spider inside the central view cone (0 if none). */
  huntingInView(cam: THREE.Camera) {
    const f = cam.getWorldDirection(tv[0]); let best = 0;
    for (const c of this.list) {
      if (!(c instanceof WolfSpider) || !(c.state === 'stalk' || c.state === 'crouch' || c.state === 'charge')) continue;
      const d = tv[1].copy(c.group.position).sub(cam.position); const L = d.length();
      if (L < 70 && d.dot(f) / L > 0.88 && (!best || L < best)) best = L;
    }
    return best;
  }
  /** Distance to the nearest hunting spider and whether it is charging (drives the music/heartbeat). */
  danger(p: THREE.Vector3) {
    let d = 1e9, state = '';
    for (const c of this.list) if (c instanceof WolfSpider) { const k = c.pos.distanceTo(p); if (k < d) { d = k; state = c.state; } }
    return { d, state };
  }
}
