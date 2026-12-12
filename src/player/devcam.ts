import * as THREE from 'three/webgpu';
import { supportHeight } from '../world/world';
import type { Input } from './input';

// Free-fly dev camera with saved shot angles (used for milestone screenshots). Toggle with F.
export const SHOTS: Record<string, { p: [number, number, number]; yaw: number; pitch: number }> = {
  // bug-eye at spawn looking toward the low morning sun (backlight)
  sun: { p: [20, 0.35, 0], yaw: 2.64, pitch: 0.08 },
  // bug-eye looking at the hero boulder, sun behind camera
  boulder: { p: [-22, 0.35, 190], yaw: 0.1, pitch: 0.1 },
  // elevated: top of a tall grass blade looking out over the meadow
  high: { p: [40, 45, -30], yaw: 2.21, pitch: -0.22 },
  // 30 cm up a grass blade, ~7 m from the oak, looking up into the crown
  oak: { p: [-860, 30, 630], yaw: 2.18, pitch: 0.5 },
  // bug-eye at the foot of the spawn dandelion
  dandelion: { p: [34, 0.35, 16], yaw: -2.575, pitch: 0.45 },
  // 50 cm up a grass blade at spawn, looking at the oak 18 m away
  oakfar: { p: [30, 50, 10], yaw: 2.18, pitch: 0.22 },
};

export class DevCam {
  yaw = 0; pitch = 0; speed = 20; enabled = false;
  constructor(public camera: THREE.PerspectiveCamera, private input: Input) {}
  shot(name: string) {
    const s = SHOTS[name]; if (!s) return;
    const [x, h, z] = s.p;
    this.enabled = true;
    this.camera.position.set(x, supportHeight(x, z) + h, z);
    this.yaw = s.yaw; this.pitch = s.pitch;
    if (this.camera.fov !== 72) { this.camera.fov = 72; this.camera.updateProjectionMatrix(); }
    this.apply();
  }
  /** Take over from wherever the camera currently is. */
  takeOver() {
    const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.yaw = e.y; this.pitch = e.x; this.enabled = true;
    if (this.camera.fov !== 72) { this.camera.fov = 72; this.camera.updateProjectionMatrix(); }
  }
  apply() { this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ'); }
  update(dt: number) {
    const I = this.input;
    this.yaw -= I.dx * 0.0022 + ((I.down('ArrowRight') ? 1 : 0) - (I.down('ArrowLeft') ? 1 : 0)) * dt * 1.8;
    this.pitch = THREE.MathUtils.clamp(this.pitch - I.dy * 0.0022 + ((I.down('ArrowUp') ? 1 : 0) - (I.down('ArrowDown') ? 1 : 0)) * dt * 1.2, -1.5, 1.5);
    const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)), r = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const sp = this.speed * (I.down('ShiftLeft') ? 6 : 1) * dt;
    const p = this.camera.position;
    if (I.down('KeyW')) p.addScaledVector(f, sp);
    if (I.down('KeyS')) p.addScaledVector(f, -sp);
    if (I.down('KeyA')) p.addScaledVector(r, -sp);
    if (I.down('KeyD')) p.addScaledVector(r, sp);
    if (I.down('KeyE')) p.y += sp;
    if (I.down('KeyQ')) p.y -= sp;
    p.y = Math.max(p.y, supportHeight(p.x, p.z) + 0.2);
    this.apply();
  }
}
