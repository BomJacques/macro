// @ts-nocheck
// Ladybird controller: walk, climb grass blades / dandelion stalks, short stamina-limited flights.
// Speeds from the macro research: walk ~5 cm/s (sprint 10), flight ~1 m/s for a few seconds.
import * as THREE from 'three/webgpu';
import { supportHeight as groundHeight, supportNormal, resolveBlockers, POND } from '../world/world';

/** Walkable height: the ground, or the pond's surface film (a 7 mm beetle is held up by surface tension). */
function supportHeight(x: number, z: number) {
  const h = groundHeight(x, z);
  return h < POND.y && Math.hypot(x - POND.x, z - POND.z) < POND.r * 1.4 ? POND.y : h;
}
const onWater = (x: number, z: number) => groundHeight(x, z) < POND.y - 0.05 && Math.hypot(x - POND.x, z - POND.z) < POND.r * 1.4;
import { Grass, ENV } from '../world/grass';
import { stalks } from '../world/flora';
import { Ladybird, ViewModel } from './ladybird';
import { Input } from './input';

export type Mode = 'ground' | 'climb' | 'fly';
const UP = new THREE.Vector3(0, 1, 0);
const EYE = 0.3;              // eye height above the feet (3 mm)
const WALK = 5, SPRINT = 10, CLIMB = 3.5, FLY = 100, FLY_FAST = 140;

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), m4 = new THREE.Matrix4();

export class Beetle {
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  up = new THREE.Vector3(0, 1, 0);
  fwd = new THREE.Vector3(0, 0, -1);
  yaw = 0; pitch = 0; roll = 0;
  mode: Mode = 'ground';
  view: 'first' | 'third' = 'first';
  stamina = 100;
  /** Stamina regen multiplier (survival lowers it when the bug is starving). */
  staminaScale = 1;
  /** Frozen (dead): no input, the body lies still. */
  frozen = false;
  thrusting = false;
  climb: any = null;          // {kind, b|st, t, len, side}
  speed = 0;                  // ground speed for animation
  bob = 0; bobPhase = 0;
  fov = 72;
  model: Ladybird; vm: ViewModel;
  hint = '';
  private time = 0; private smoothY = 0;

  constructor(scene: THREE.Scene, public camera: THREE.PerspectiveCamera, public input: Input, public grass: Grass) {
    this.model = new Ladybird(scene);
    this.vm = new ViewModel(camera);
  }

  spawn(x: number, z: number, yaw = 0) {
    this.pos.set(x, supportHeight(x, z), z); this.smoothY = this.pos.y;
    this.vel.set(0, 0, 0); this.mode = 'ground'; this.climb = null; this.yaw = yaw; this.pitch = 0.05;
  }

  /** Look direction from yaw/pitch (world space). */
  lookDir(out = new THREE.Vector3()) { return out.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch)); }

  update(dt: number) {
    const I = this.input;
    this.time += dt;
    // look: mouse (pointer lock) or arrow keys when the page can't lock the pointer
    this.yaw -= I.dx * 0.0022 + ((I.down('ArrowRight') ? 1 : 0) - (I.down('ArrowLeft') ? 1 : 0)) * dt * 1.8;
    this.pitch = THREE.MathUtils.clamp(this.pitch - I.dy * 0.0022 + ((I.down('ArrowUp') ? 1 : 0) - (I.down('ArrowDown') ? 1 : 0)) * dt * 1.2, -1.45, 1.45);
    if (I.hit('KeyV')) this.view = this.view === 'first' ? 'third' : 'first';

    if (this.frozen) { this.speed = 0; this.vel.set(0, 0, 0); if (this.mode === 'climb') { this.mode = 'ground'; this.climb = null; } this.pos.y = supportHeight(this.pos.x, this.pos.z); this.mode = 'ground'; }
    else if (this.mode === 'ground') this.updateGround(dt);
    else if (this.mode === 'climb') this.updateClimb(dt);
    else this.updateFly(dt);

    // stamina regenerates when not flying
    if (this.mode !== 'fly' || !this.thrusting) this.stamina = Math.min(100, this.stamina + dt * (this.mode === 'fly' ? 4 : 12) * this.staminaScale);

    // grass push: off while climbing (the CPU blade replica has no push, so the bug must not bend its own blade)
    ENV.player.value.copy(this.mode === 'climb' ? v1.set(0, -1e5, 0) : this.pos);

    this.placeModel(dt);
    this.placeCamera(dt);
  }

  // ------------------------------------------------------------ ground
  updateGround(dt: number) {
    const I = this.input;
    const f = v1.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const r = v2.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const mx = (I.down('KeyD') ? 1 : 0) - (I.down('KeyA') ? 1 : 0), mz = (I.down('KeyW') ? 1 : 0) - (I.down('KeyS') ? 1 : 0);
    const sp = I.down('ShiftLeft') ? SPRINT : WALK;
    const move = v3.set(0, 0, 0).addScaledVector(f, mz).addScaledVector(r, mx);
    const len = move.length();
    // slow down on steep ground (climbing a pebble or root)
    supportNormal(this.pos.x, this.pos.z, this.up);
    const water = onWater(this.pos.x, this.pos.z);
    if (water) this.up.set(0, 1, 0);
    const slow = (0.45 + 0.55 * this.up.y) * (water ? 0.35 : 1);   // legs skid on the surface film
    const target = len > 0 ? move.multiplyScalar(sp * slow / len) : move;
    this.vel.x += (target.x - this.vel.x) * Math.min(1, dt * 12);
    this.vel.z += (target.z - this.vel.z) * Math.min(1, dt * 12);
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    resolveBlockers(this.pos, 0.35);
    const h = supportHeight(this.pos.x, this.pos.z);
    if (h < this.pos.y - 0.8) { this.mode = 'fly'; this.thrusting = false; this.vel.y = 0; return; }   // walked off an edge
    this.pos.y = h;
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.speed > 0.3) this.fwd.set(this.vel.x, 0, this.vel.z).normalize();
    else this.fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));

    const grab = this.findClimbable();
    this.hint = grab ? (grab.kind === 'stalk' ? 'E  climb dandelion stalk' : 'E  climb grass blade') : water ? 'on the water film  ·  Space  fly' : 'Space  fly';
    if (I.hit('KeyE') && grab) this.startClimb(grab);
    else if (I.hit('Space') && this.stamina > 15) { this.mode = 'fly'; this.thrusting = true; this.vel.y = 35; this.vel.addScaledVector(this.lookDir(v1).setY(0).normalize(), 20); }
  }

  // ------------------------------------------------------------ climbing
  findClimbable() {
    const probe = v3.copy(this.pos).addScaledVector(UP, 0.4);
    let best = null;
    const g = this.grass.nearest(probe, 1.0, 1.4);
    if (g) best = { kind: 'blade', b: g.b, t: g.t, d: g.d, len: g.b.h };
    for (const st of stalks) {
      const dx = st.pts[0].x - probe.x, dz = st.pts[0].z - probe.z;
      if (dx * dx + dz * dz > 60 * 60) continue;
      for (let k = 0; k < st.pts.length; k++) {
        const d = st.pts[k].distanceTo(probe);
        if (d < 1.2 && (!best || d < best.d)) best = { kind: 'stalk', st, t: k / (st.pts.length - 1), d, len: st.pts[0].distanceTo(st.top) };
      }
    }
    return best;
  }
  climbPoint(c, t, out: THREE.Vector3, tan: THREE.Vector3) {
    if (c.kind === 'blade') { Grass.point(c.b, t, out, tan); return out; }
    const pts = c.st.pts, n = pts.length - 1, f = THREE.MathUtils.clamp(t, 0, 1) * n, i = Math.min(n - 1, Math.floor(f));
    out.copy(pts[i]).lerp(pts[i + 1], f - i);
    tan.subVectors(pts[i + 1], pts[i]).normalize();
    return out;
  }
  startClimb(c) {
    const p = this.climbPoint(c, c.t, v1, v2);
    const side = v3.subVectors(this.pos, p).setY(0);
    if (side.lengthSq() < 1e-6) side.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.climb = { ...c, t: Math.max(0.02, c.t), side: side.normalize().clone(), r: c.kind === 'stalk' ? 0.3 : 0.12 };
    this.mode = 'climb'; this.vel.set(0, 0, 0);
  }
  updateClimb(dt: number) {
    const I = this.input, c = this.climb;
    const dir = (I.down('KeyW') ? 1 : 0) - (I.down('KeyS') ? 1 : 0);
    c.t = THREE.MathUtils.clamp(c.t + dir * CLIMB * (I.down('ShiftLeft') ? 1.6 : 1) * dt / Math.max(4, c.len), 0, c.kind === 'blade' ? 0.97 : 1);
    // circle around the stem with A/D
    const turn = ((I.down('KeyD') ? 1 : 0) - (I.down('KeyA') ? 1 : 0)) * dt * 2.2;
    if (turn) c.side.applyAxisAngle(UP, turn);
    const tan = v2; const p = this.climbPoint(c, c.t, v1, tan);
    const n = v3.copy(c.side).addScaledVector(tan, -c.side.dot(tan)).normalize();
    this.pos.copy(p).addScaledVector(n, c.r);
    // over the last few % of a dandelion stalk, walk up onto the flower head rather than through it
    if (c.kind === 'stalk' && c.t > 0.95) {
      const k = (c.t - 0.95) / 0.05;
      this.pos.addScaledVector(n, -c.r * k).addScaledVector(tan, (c.st.clock ? 3.3 : 1.15) * k);
      n.lerp(tan, k).normalize();
    }
    this.up.copy(n); this.fwd.copy(tan);
    this.speed = Math.abs(dir) * CLIMB;
    this.hint = c.t > 0.9 ? 'Space  take off   ·   E  let go' : 'W/S  climb   ·   A/D  circle   ·   E  let go';
    if (c.t <= 0.0 && dir < 0) { this.mode = 'ground'; this.climb = null; this.pos.y = supportHeight(this.pos.x, this.pos.z); return; }
    if (I.hit('Space') && this.stamina > 15) { this.mode = 'fly'; this.thrusting = true; this.vel.copy(this.lookDir(v1)).multiplyScalar(60).add(v2.set(0, 25, 0)); this.climb = null; return; }
    if (I.hit('KeyE')) { this.mode = 'fly'; this.thrusting = false; this.vel.set(0, 0, 0).addScaledVector(n, 8); this.climb = null; }
  }

  // ------------------------------------------------------------ flight
  updateFly(dt: number) {
    const I = this.input;
    if (I.hit('Space') && this.stamina > 5) this.thrusting = !this.thrusting || this.vel.y < -20 ? true : this.thrusting;
    if (this.stamina <= 0) this.thrusting = false;
    const look = this.lookDir(v1);
    if (this.thrusting) {
      this.stamina = Math.max(0, this.stamina - dt * 16);   // ~6 s of powered flight
      const sp = I.down('ShiftLeft') ? FLY_FAST : FLY;
      const climbIn = (I.down('Space') ? 1 : 0) - (I.down('KeyC') || I.down('ControlLeft') ? 1 : 0);
      const fwdIn = I.down('KeyW') ? 1 : I.down('KeyS') ? -0.15 : 0.05;   // W flies forward; release to hover, S backs off
      const target = v2.copy(look).multiplyScalar(sp * fwdIn);
      target.y += climbIn * 45;
      this.vel.lerp(target, Math.min(1, dt * 2.5));
      this.vel.y += Math.sin(this.time * 9) * 6 * dt;          // small flight wobble
    } else {
      // unpowered: fall with drag, elytra give a little lift
      this.vel.y -= 300 * dt;
      this.vel.multiplyScalar(Math.exp(-dt * 1.6));
      this.vel.y = Math.max(this.vel.y, -90);
    }
    this.pos.addScaledVector(this.vel, dt);
    resolveBlockers(this.pos, 0.35);
    const h = supportHeight(this.pos.x, this.pos.z);
    if (this.pos.y <= h) {
      this.pos.y = h;
      // powered flight skims up over rising ground; land only when unpowered, descending on purpose, or nearly stopped
      const hs = Math.hypot(this.vel.x, this.vel.z);
      // only skim up a slope when deliberately flying forward and looking up; otherwise touching down lands
      if (this.thrusting && I.down('KeyW') && !I.down('KeyC') && this.pitch > 0.08 && hs > 25) { this.pos.y = h + 0.05; this.vel.y = Math.max(this.vel.y, 20); }
      else { this.mode = 'ground'; this.thrusting = false; this.vel.set(0, 0, 0); }
    }
    this.up.copy(UP);
    const hv = v2.set(this.vel.x, 0, this.vel.z);
    if (hv.lengthSq() > 1) this.fwd.copy(hv.normalize());
    this.speed = 0;
    // grab a blade or stalk mid-air
    const grab = this.findClimbable();
    this.hint = grab ? 'E  grab' : this.thrusting ? 'W  fly   ·   Space  climb   ·   C  descend' : (this.stamina > 5 ? 'Space  flap' : 'out of breath');
    if (grab && I.hit('KeyE')) this.startClimb(grab);
  }

  // ------------------------------------------------------------ presentation
  placeModel(dt: number) {
    const R = this.model.root;
    const up = this.up, fwd = v1.copy(this.fwd).addScaledVector(up, -this.fwd.dot(up)).normalize();
    const right = v2.crossVectors(fwd, up).normalize();
    m4.makeBasis(right, up, v3.copy(fwd).negate());
    R.quaternion.slerp(new THREE.Quaternion().setFromRotationMatrix(m4), Math.min(1, dt * 14));
    R.position.copy(this.pos);
    const flying = this.mode === 'fly' ? 1 : 0;
    this.model.animate(dt, this.speed, flying, this.time);
    // in first person the model's own antennae are replaced by the view model's
    // first person: the camera sits in the head, so the body is hidden (it would fill the frame)
    R.visible = this.view === 'third';
  }
  placeCamera(dt: number) {
    const cam = this.camera;
    const moving = Math.min(1, this.speed / WALK);
    this.bobPhase += dt * this.speed * 3.2;
    this.bob = Math.abs(Math.sin(this.bobPhase)) * 0.008 * moving;
    const flying = this.mode === 'fly' ? 1 : 0;
    // bank into turns while flying
    const yawRate = this.input.dx * 0.0022 / Math.max(dt, 1e-3);
    this.roll += ((flying ? -yawRate * 0.08 : Math.sin(this.bobPhase * 0.5) * 0.012 * moving) - this.roll) * Math.min(1, dt * 6);
    const targetFov = flying ? (this.thrusting ? 84 : 78) : 72;
    this.fov += (targetFov - this.fov) * Math.min(1, dt * 3);
    if (Math.abs(cam.fov - this.fov) > 0.01) { cam.fov = this.fov; cam.updateProjectionMatrix(); }

    if (this.view === 'first') {
      // eye sits at the front of the head, 3 mm above the feet
      const eye = v1.copy(this.pos).addScaledVector(this.up, EYE + this.bob).addScaledVector(this.fwd, 0.3);
      this.smoothY += (eye.y - this.smoothY) * Math.min(1, dt * (this.mode === 'ground' ? 18 : 40));
      if (this.mode === 'ground') eye.y = this.smoothY; else this.smoothY = eye.y;
      cam.position.copy(eye);
      this.vm.group.visible = true;
    } else {
      const look = this.lookDir(v2);
      const target = v1.copy(this.pos).addScaledVector(this.up, 0.25);
      const p = v3.copy(target).addScaledVector(look, -2.4).addScaledVector(UP, 0.5);
      p.y = Math.max(p.y, supportHeight(p.x, p.z) + 0.25);
      if (this.mode === 'fly') cam.position.copy(p); else cam.position.lerp(p, Math.min(1, dt * 12));
      this.vm.group.visible = false;
    }
    cam.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
    this.vm.animate(this.time, moving, flying, this.bob);
  }
}
