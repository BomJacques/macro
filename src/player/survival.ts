// @ts-nocheck
// Survival: energy (hunger), health, eating, damage and death.
// A ladybird burns energy all the time and much faster in the air; aphids and pollen refill it.
import * as THREE from 'three/webgpu';
import { foods } from '../world/flora';
import type { Beetle } from './beetle';

export type FoodKind = 'aphid' | 'pollen' | 'seed';
const RESPAWN: Record<string, number> = { aphid: 150, seed: 240, pollen: 90 };   // seconds until food regrows
const BITE: Record<string, number> = { aphid: 1, seed: 1, pollen: 0.34 };          // share of a food eaten per bite
const NAME: Record<string, string> = { aphid: 'aphid', seed: 'seed', pollen: 'pollen' };

const m4 = new THREE.Matrix4(), v = new THREE.Vector3(), zero = new THREE.Matrix4().makeScale(0, 0, 0);

export interface SurvivalEvents {
  onEat?(kind: string): void;
  onHurt?(amount: number, cause: string): void;
  onDeath?(cause: string): void;
}

export class Survival {
  energy = 80;
  health = 100;
  dead = false;
  cause = '';
  /** Seconds since death (drives the death screen fade). */
  deadFor = 0;
  /** Food currently within reach of the mandibles, if any. */
  reach: any = null;
  /** Short-lived feedback for the HUD ("+9 aphid"). */
  toast = ''; toastT = 0;
  hurtFlash = 0;
  chewing = 0;
  timeAlive = 0; eaten = 0;
  private respawnQ: { f: any; at: number }[] = [];
  private clock = 0;

  constructor(public beetle: Beetle, public events: SurvivalEvents = {}) {}

  /** Mouth position: front of the head, slightly below the eyes. */
  mouth(out = v) { const b = this.beetle; return out.copy(b.pos).addScaledVector(b.up, 0.14).addScaledVector(b.fwd, 0.36); }

  findFood() {
    const m = this.mouth(new THREE.Vector3());
    let best = null, bd = 1e9;
    for (const f of foods) {
      if (!f.alive) continue;
      const dx = f.p.x - m.x, dz = f.p.z - m.z;
      if (dx * dx + dz * dz > 25) continue;              // cheap 5 cm reject
      const d = f.p.distanceTo(m) - (f.radius ?? 0.8) * 0.6;
      if (d < 0.55 && d < bd) { bd = d; best = f; }
    }
    return best;
  }

  eat(f) {
    const share = BITE[f.kind] ?? 1;
    const gain = f.value * share;
    this.energy = Math.min(100, this.energy + gain);
    this.health = Math.min(100, this.health + gain * 0.25);
    f.left = (f.left ?? 1) - share;
    if (f.left <= 1e-3) {
      f.alive = false; f.left = 1;
      if (f.item?.mesh) { f.item.mesh.setMatrixAt(f.item.index, zero); f.item.mesh.instanceMatrix.needsUpdate = true; }
      this.respawnQ.push({ f, at: this.clock + (RESPAWN[f.kind] ?? 120) });
    }
    this.chewing = 0.6;
    this.eaten++;
    this.toast = `+${Math.round(gain)}  ${NAME[f.kind] ?? f.kind}`; this.toastT = 1.6;
    this.events.onEat?.(f.kind);
  }

  damage(amount: number, cause: string) {
    if (this.dead) return;
    this.health -= amount;
    this.hurtFlash = Math.min(1, this.hurtFlash + amount / 40);
    this.events.onHurt?.(amount, cause);
    if (this.health <= 0) { this.health = 0; this.dead = true; this.cause = cause; this.deadFor = 0; this.events.onDeath?.(cause); }
  }

  respawn(spawnFn: () => void) {
    this.dead = false; this.health = 100; this.energy = 70; this.cause = ''; this.timeAlive = 0; this.eaten = 0; this.hurtFlash = 0;
    spawnFn();
  }

  update(dt: number, eatPressed: boolean) {
    this.clock += dt;
    this.toastT = Math.max(0, this.toastT - dt);
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 0.8);
    this.chewing = Math.max(0, this.chewing - dt);
    // regrow eaten food
    for (let i = this.respawnQ.length - 1; i >= 0; i--) {
      const r = this.respawnQ[i];
      if (this.clock < r.at) continue;
      r.f.alive = true;
      const it = r.f.item;
      if (it?.mesh) { m4.compose(it.p, it.q, it.s); it.mesh.setMatrixAt(it.index, m4); it.mesh.instanceMatrix.needsUpdate = true; }
      this.respawnQ.splice(i, 1);
    }
    if (this.dead) { this.deadFor += dt; this.reach = null; return; }
    this.timeAlive += dt;
    const b = this.beetle;
    // metabolism: ~5 min from full to empty at rest; walking costs a little, powered flight a lot
    const burn = 0.32 + (b.mode === 'ground' ? b.speed * 0.02 : 0) + (b.mode === 'fly' && b.thrusting ? 1.6 : 0) + (b.mode === 'climb' ? 0.12 : 0);
    this.energy = Math.max(0, this.energy - burn * dt);
    if (this.energy <= 0) this.damage(1.5 * dt, 'starvation');
    else if (this.energy > 35) this.health = Math.min(100, this.health + dt * 1.2);
    // hungry bugs recover their breath slowly
    b.staminaScale = this.energy < 15 ? 0.45 : 1;

    this.reach = b.mode !== 'fly' ? this.findFood() : null;
    if (this.reach && eatPressed && this.chewing <= 0) this.eat(this.reach);
  }
}
