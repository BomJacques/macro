// @ts-nocheck
// Ambient life around the player: gnat swarms dancing in the light, butterflies working the dandelions,
// and a songbird that passes overhead now and then — and will snatch a ladybird flying high in the open.
// All of it lives near the camera and is recycled as you move, so the cost stays flat.
import * as THREE from 'three/webgpu';
import { vec3, float, mix, smoothstep, length, positionLocal, uv, max, min, abs, sin, uniform } from 'three/tsl';
import { supportHeight } from '../world';
import { stalks } from '../flora';
import { ATMOS } from '../../render/atmos';
import { n01 } from '../terrain';
import { mulberry32, clamp } from '../../core/noise';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const rng = mulberry32(4242);
const R = (a: number, b: number) => a + (b - a) * rng();
const t0 = V(), t1 = V(), t2 = V();
const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = V(), e = new THREE.Euler();

// ------------------------------------------------------------------ gnats
const SWARMS = 9, PER = 36;
class Gnats {
  body: THREE.InstancedMesh; wings: THREE.InstancedMesh;
  swarms = Array.from({ length: SWARMS }, () => ({ c: V(1e6, 0, 0), seed: R(0, 100), r: R(3, 7) }));
  level = 0;   // proximity of the nearest swarm, 0..1 (drives the whine)
  constructor(scene) {
    const n = SWARMS * PER;
    const bm = new THREE.MeshStandardNodeMaterial({ color: 0x14100c, roughness: 0.5 });
    this.body = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 6, 4), bm, n);
    // wings: tiny quads that catch the sun — gnats in a light shaft glitter, in shade they vanish
    const wm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const d = length(uv().sub(0.5)).mul(2);
    wm.colorNode = ATMOS.lightColor.mul(0.5).mul(ATMOS.day);
    wm.opacityNode = smoothstep(1.0, 0.2, d).mul(0.55);
    this.wings = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), wm, n);
    for (const m of [this.body, this.wings]) { m.frustumCulled = false; scene.add(m); }
    this.body.castShadow = false;
  }
  update(dt, t, cam) {
    const day = ATMOS.day.value as number;
    const on = day > 0.15;
    this.body.visible = this.wings.visible = on;
    if (!on) { this.level = 0; return; }
    let near = 1e9, k = 0;
    for (const s of this.swarms) {
      // recycle swarms that drifted out of range: respawn somewhere ahead-ish of the camera, hovering over the grass
      if (Math.hypot(s.c.x - cam.x, s.c.z - cam.z) > 420) {
        const a = R(0, 6.28), r = R(40, 380);
        s.c.set(cam.x + Math.cos(a) * r, 0, cam.z + Math.sin(a) * r);
        s.c.y = supportHeight(s.c.x, s.c.z) + R(12, 70); s.r = R(3, 8);
      }
      s.c.x += Math.sin(t * 0.13 + s.seed) * dt * 3; s.c.z += Math.cos(t * 0.11 + s.seed) * dt * 3;
      near = Math.min(near, s.c.distanceTo(cam));
      for (let i = 0; i < PER; i++, k++) {
        const ph = s.seed + i * 7.31, f = 1 + (i % 5) * 0.37;
        // nuptial dance: fast vertical bobbing on slower lissajous loops
        t0.set(Math.sin(t * 1.3 * f + ph) * s.r, Math.sin(t * 4.1 * f + ph * 2) * s.r * 0.45 + Math.sin(t * 0.7 + ph) * 2, Math.cos(t * 1.1 * f + ph * 1.7) * s.r).add(s.c);
        sc.set(0.07, 0.07, 0.17);
        q.setFromEuler(e.set(0, t * 0.5 + ph, 0));
        m4.compose(t0, q, sc); this.body.setMatrixAt(k, m4);
        const flick = 0.12 + 0.12 * Math.abs(Math.sin(t * 90 + ph));   // wing shimmer
        sc.set(flick * 2.2, flick * 2.2, 1);
        t1.subVectors(cam, t0).normalize(); q.setFromUnitVectors(t2.set(0, 0, 1), t1);   // billboard
        m4.compose(t0, q, sc); this.wings.setMatrixAt(k, m4);
      }
    }
    this.body.instanceMatrix.needsUpdate = true; this.wings.instanceMatrix.needsUpdate = true;
    this.level = clamp(1 - near / 40, 0, 1) * day;
  }
}

// ------------------------------------------------------------------ butterflies
function wingMaterial(variant: number) {
  const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.75, alphaTest: 0.5 });
  // wing plane: x 0 (root) .. 1 (tip), z -0.5 (hind) .. 0.5 (front). Fore- and hindwing are two rotated ellipses.
  const p = positionLocal;
  const fx = p.x.sub(0.5), fz = p.z.sub(0.16);
  const fore = fx.mul(0.94).add(fz.mul(0.34)).div(0.56).pow2().add(fz.mul(0.94).sub(fx.mul(0.34)).div(0.27).pow2());
  const hx = p.x.sub(0.3), hz = p.z.add(0.2);
  const hind = hx.div(0.36).pow2().add(hz.div(0.29).pow2());
  const inside = min(fore, hind);
  m.opacityNode = smoothstep(1.06, 0.94, inside);
  const edge = smoothstep(0.62, 0.9, inside);                       // dark margin
  const veins = smoothstep(0.035, 0.0, abs(sin(p.x.mul(9).add(p.z.mul(4)).mul(3.14)))).mul(0.25);
  const g = n01(p.mul(14)).mul(0.25).add(0.85);
  let base, mark;
  if (variant === 0) {        // warm orange with black margin and a row of pale spots
    base = vec3(0.85, 0.36, 0.06);
    mark = smoothstep(0.08, 0.04, length(vec3(p.x.sub(0.78), 0, p.z.sub(0.28))));
  } else {                    // pale sulphur yellow with a single orange dot
    base = vec3(0.92, 0.86, 0.42);
    mark = smoothstep(0.05, 0.02, length(vec3(p.x.sub(0.45), 0, p.z.sub(0.12))));
  }
  const spot = variant === 0 ? vec3(0.95, 0.92, 0.8) : vec3(0.95, 0.5, 0.1);
  const margin = variant === 0 ? vec3(0.03, 0.02, 0.015) : vec3(0.75, 0.66, 0.28);
  m.colorNode = mix(mix(base, spot, mark), margin, edge).mul(g).mul(float(1).sub(veins));
  return m;
}

class Butterfly {
  group = new THREE.Group(); wl: THREE.Mesh; wr: THREE.Mesh;
  pos = V(); vel = V(); target = V(); state = 'fly'; timer = 0; phase = R(0, 6); heading = 0;
  constructor(scene, mats, bodyMat, public size = R(2.2, 2.8)) {
    const wg = new THREE.PlaneGeometry(1, 1, 8, 8); wg.rotateX(-Math.PI / 2); wg.translate(0.5, 0, 0);
    const v = rng() < 0.6 ? 0 : 1;
    this.wr = new THREE.Mesh(wg, mats[v]); this.wl = new THREE.Mesh(wg, mats[v]); this.wl.scale.x = -1;
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.9, 4, 8), bodyMat); body.rotation.x = Math.PI / 2;
    for (const m of [this.wr, this.wl, body]) { m.castShadow = true; this.group.add(m); }
    this.group.scale.setScalar(size);
    scene.add(this.group);
  }
  pickFlower(cam) {
    for (let i = 0; i < 20; i++) {
      const s = stalks[Math.floor(rng() * stalks.length)];
      if (s.kind === 'dandelion' && !s.clock && Math.hypot(s.top.x - cam.x, s.top.z - cam.z) < 500) { this.target.copy(s.top).y += 0.7; return; }
    }
    const a = R(0, 6.28), r = R(50, 400);
    this.target.set(cam.x + Math.cos(a) * r, 0, cam.z + Math.sin(a) * r); this.target.y = supportHeight(this.target.x, this.target.z) + R(40, 120);
  }
  update(dt, t, cam, player) {
    if (this.pos.distanceTo(cam) > 900) {           // recycle near the player
      const a = R(0, 6.28), r = R(150, 500);
      this.pos.set(cam.x + Math.cos(a) * r, 0, cam.z + Math.sin(a) * r); this.pos.y = supportHeight(this.pos.x, this.pos.z) + R(40, 150);
      this.state = 'fly'; this.pickFlower(cam);
    }
    let flap: number;
    if (this.state === 'fly') {
      t0.subVectors(this.target, this.pos); const d = t0.length();
      const sp = clamp(d * 0.8, 15, 70);
      t0.normalize().multiplyScalar(sp);
      t0.y += Math.sin(t * 7 + this.phase) * 30;                       // the up-and-down butterfly lurch
      t0.x += Math.sin(t * 1.7 + this.phase) * 18; t0.z += Math.cos(t * 1.3 + this.phase) * 18;
      this.vel.lerp(t0, Math.min(1, dt * 3));
      this.pos.addScaledVector(this.vel, dt);
      const g = supportHeight(this.pos.x, this.pos.z) + 8; if (this.pos.y < g) this.pos.y = g;
      flap = Math.sin(t * 52 + this.phase) * 0.9 + 0.35;
      this.heading = Math.atan2(this.vel.x, this.vel.z);
      if (d < 2) { this.state = 'sit'; this.timer = R(4, 14); this.pos.copy(this.target); }
      this.timer -= dt; if (this.timer < -25) { this.pickFlower(cam); this.timer = 0; }
    } else {
      // basking on a flower head: wings slowly open and close
      flap = 0.15 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.6 + this.phase));
      this.timer -= dt;
      const near = player && !player.dead && player.pos.distanceTo(this.pos) < 6;
      if (this.timer <= 0 || near) { this.state = 'fly'; this.pickFlower(cam); this.vel.set(0, 40, 0); this.timer = 0; }
    }
    this.group.position.copy(this.pos);
    this.group.rotation.set(0, this.heading, 0);
    this.wr.rotation.z = flap; this.wl.rotation.z = -flap;
  }
}

// ------------------------------------------------------------------ songbird
class Bird {
  group = new THREE.Group(); wings: THREE.Group[] = [];
  pos = V(1e6, 0, 0); vel = V(); state = 'away'; timer = R(20, 45); diveT = 0; called = false;
  constructor(scene) {
    const plum = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
    const p = positionLocal;
    plum.colorNode = mix(vec3(0.33, 0.22, 0.12), vec3(0.45, 0.37, 0.27), smoothstep(0.0, -0.5, p.y)).mul(n01(p.mul(0.8)).mul(0.4).add(0.75));
    const dark = new THREE.MeshStandardNodeMaterial({ color: 0x2a1d12, roughness: 0.8 });
    const body = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), plum); body.scale.set(3.2, 3.4, 7.5);
    const head = new THREE.Mesh(new THREE.SphereGeometry(2.6, 16, 12), plum); head.position.set(0, 1.6, 6.8);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.7, 2.2, 8), dark); beak.rotation.x = Math.PI / 2; beak.position.set(0, 1.2, 9.6);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.3, 6.5), dark); tail.position.set(0, 0.4, -9.5);
    this.group.add(body, head, beak, tail);
    // wings: inner and outer panel, so the downstroke can fold
    const shape = new THREE.Shape(); shape.moveTo(0, 0); shape.lineTo(6, 2.5); shape.lineTo(13, 1.0); shape.lineTo(12, -2.5); shape.lineTo(5, -4); shape.lineTo(0, -3);
    const wg = new THREE.ShapeGeometry(shape); wg.rotateX(-Math.PI / 2);
    for (const s of [1, -1]) {
      const w = new THREE.Group(); w.position.set(s * 2.4, 1.2, 1.5);
      const m = new THREE.Mesh(wg, s > 0 ? plum : plum); m.scale.x = s; m.material.side = THREE.DoubleSide;
      w.add(m); this.group.add(w); this.wings.push(w);
    }
    this.group.traverse(o => { o.castShadow = true; });
    this.group.visible = false;
    scene.add(this.group);
  }
  /** Is the player exposed: flying well above the grass? */
  exposed(pl) { return !pl.dead && pl.mode === 'fly' && pl.pos.y - supportHeight(pl.pos.x, pl.pos.z) > 32; }
  update(dt, t, cam, pl, game) {
    this.timer -= dt;
    if (this.state === 'away') {
      this.group.visible = false;
      if (this.timer <= 0 && (ATMOS.day.value as number) > 0.3) {
        // a straight pass across the sky that crosses close to the player
        const a = R(0, 6.28), off = R(-300, 300);
        const dir = t0.set(Math.cos(a), 0, Math.sin(a));
        this.pos.set(cam.x - dir.x * 3500 + dir.z * off, supportHeight(cam.x, cam.z) + R(600, 1300), cam.z - dir.z * 3500 - dir.x * off);
        this.vel.copy(dir).multiplyScalar(R(800, 1100));
        this.state = 'pass'; this.called = false; this.timer = 9;
      }
      return;
    }
    this.group.visible = true;
    const toP = t1.subVectors(pl.pos, this.pos), dist = toP.length();
    if (this.state === 'pass') {
      if (!this.called && dist < 2200) { this.called = true; game.threat(this, 'bird'); }
      // it spots a bug flying high in the open and stoops on it
      if (this.exposed(pl) && dist < 1500) { this.state = 'dive'; this.diveT = 5; game.threat(this, 'dive'); }
      if (this.timer <= 0) { this.state = 'away'; this.timer = R(45, 100); }
    } else if (this.state === 'dive') {
      this.diveT -= dt;
      const want = t2.copy(toP).normalize().multiplyScalar(1500);
      this.vel.lerp(want, Math.min(1, dt * 2.5));
      if (dist < 7 && this.exposed(pl)) { game.hurt(100, 'a bird'); this.state = 'leave'; this.timer = 6; }
      // the bug dropped into the grass (or landed): the bird pulls up and gives up
      if (!this.exposed(pl) || this.diveT <= 0) { this.state = 'leave'; this.timer = 6; }
    } else if (this.state === 'leave') {
      this.vel.y += dt * 900; this.vel.clampLength(0, 1300);
      if (this.timer <= 0) { this.state = 'away'; this.timer = R(45, 100); }
    }
    this.pos.addScaledVector(this.vel, dt);
    const g = supportHeight(this.pos.x, this.pos.z) + 25; if (this.pos.y < g) { this.pos.y = g; this.vel.y = Math.abs(this.vel.y) * 0.5; }
    this.group.position.copy(this.pos);
    t0.copy(this.pos).add(this.vel); this.group.lookAt(t0);
    // flap in bursts with glides between (the bounding flight of small songbirds); stoop with wings tucked
    const gliding = this.state === 'dive' ? true : Math.sin(t * 1.4) > 0.3;
    const flap = gliding ? (this.state === 'dive' ? 0.9 : 0.05) : Math.sin(t * 30) * 0.8;
    this.wings[0].rotation.z = flap; this.wings[1].rotation.z = -flap;
  }
}

// ------------------------------------------------------------------ manager
export class Ambient {
  gnats: Gnats; butterflies: Butterfly[] = []; bird: Bird; time = 0;
  constructor(scene: THREE.Scene) {
    this.gnats = new Gnats(scene);
    const mats = [wingMaterial(0), wingMaterial(1)];
    const bodyMat = new THREE.MeshStandardNodeMaterial({ color: 0x1b140e, roughness: 0.8 });
    for (let i = 0; i < 7; i++) this.butterflies.push(new Butterfly(scene, mats, bodyMat));
    this.bird = new Bird(scene);
  }
  update(dt: number, player: any, game: any, cam: THREE.Vector3) {
    this.time += dt;
    const t = this.time;
    this.gnats.update(dt, t, cam);
    const day = ATMOS.day.value as number;
    for (const b of this.butterflies) { b.group.visible = day > 0.25; if (b.group.visible) b.update(dt, t, cam, player); }
    this.bird.update(dt, t, cam, player, game);
  }
}
