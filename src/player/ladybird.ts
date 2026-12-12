// @ts-nocheck
// Procedural seven-spot ladybird (Coccinella septempunctata), ~7 mm long. 1 unit = 1 cm.
// Body model for third-person, plus a first-person view model (antennae) attached to the camera.
import * as THREE from 'three/webgpu';
import { vec3, float, mix, smoothstep, normalize, positionLocal, dot, max, uniform, sin, abs } from 'three/tsl';
import { n01 } from '../world/terrain';

const L = 0.7, W = 0.55, H = 0.32;   // body length, width, height (cm)

/** Seven black spots on a glossy red dome, computed from the unit-sphere direction. */
function elytraMaterial() {
  const m = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.32, clearcoat: 1.0, clearcoatRoughness: 0.08, side: THREE.DoubleSide });
  const d = normalize(positionLocal);
  const spot = (x, y, z, r) => smoothstep(r, r * 0.82, float(1).sub(dot(d, normalize(vec3(x, y, z)))).mul(2.0).sqrt());
  let s = spot(0, 0.55, -0.83, 0.3);                                                  // scutellar spot on the midline
  for (const sx of [-1, 1]) {
    s = max(s, spot(0.55 * sx, 0.7, -0.45, 0.24));
    s = max(s, spot(0.78 * sx, 0.45, 0.1, 0.27));
    s = max(s, spot(0.42 * sx, 0.62, 0.6, 0.24));
  }
  const red = vec3(0.62, 0.035, 0.012).mul(n01(positionLocal.mul(40.0)).mul(0.15).add(0.92));
  m.colorNode = mix(red, vec3(0.012, 0.01, 0.01), s);
  m.roughnessNode = mix(0.3, 0.5, s);
  m.clearcoatNode = mix(1.0, 0.35, s);          // black spots are less glassy than the red
  m.clearcoatRoughnessNode = mix(0.08, 0.3, s);
  return m;
}
function blackMat(rough = 0.35) { return new THREE.MeshPhysicalNodeMaterial({ color: 0x050403, roughness: rough, clearcoat: 0.6, clearcoatRoughness: 0.2 }); }
function pronotumMaterial() {
  const m = blackMat(0.3);
  const d = normalize(positionLocal);
  const patch = smoothstep(0.45, 0.6, abs(d.x)).mul(smoothstep(0.1, -0.35, d.z));     // cream front corners
  m.colorNode = mix(vec3(0.01, 0.009, 0.008), vec3(0.85, 0.82, 0.7), patch);
  return m;
}

export class Ladybird {
  root = new THREE.Group();
  body = new THREE.Group();
  elyL: THREE.Mesh; elyR: THREE.Mesh; wingL: THREE.Mesh; wingR: THREE.Mesh;
  legs: { hip: THREE.Group; knee: THREE.Group; side: number; idx: number }[] = [];
  antennae: THREE.Group[] = [];
  gait = 0; open = 0;
  constructor(scene: THREE.Scene) {
    scene.add(this.root);
    this.root.add(this.body);
    this.body.position.y = 0.17;
    const ely = elytraMaterial();
    // each elytron is half a dome so it can lift and spread for flight
    for (const side of [-1, 1]) {
      const g = new THREE.SphereGeometry(1, 40, 20, side < 0 ? Math.PI : 0, Math.PI, 0, Math.PI / 2);
      g.rotateY(-Math.PI / 2);   // seam runs along the body axis (z)
      const m = new THREE.Mesh(g, ely);
      m.scale.set(W / 2, H, L * 0.42);
      const pivot = new THREE.Group(); pivot.position.set(0, 0.0, -L * 0.14); pivot.add(m); m.position.z = L * 0.14 + 0.04;
      this.body.add(pivot);
      m.castShadow = true;
      if (side < 0) this.elyL = pivot as any; else this.elyR = pivot as any;
    }
    // underside plate
    const under = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), blackMat(0.6));
    under.scale.set(W / 2 * 0.92, 0.06, L * 0.4); under.position.z = 0.04; this.body.add(under);
    // pronotum + head
    const pro = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), pronotumMaterial());
    pro.scale.set(W * 0.42, H * 0.55, L * 0.17); pro.position.set(0, 0.0, -L * 0.33); pro.castShadow = true; this.body.add(pro);
    const head = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), blackMat(0.3));
    head.scale.set(W * 0.27, H * 0.33, L * 0.1); head.position.set(0, 0.02, -L * 0.47); this.body.add(head);
    for (const sx of [-1, 1]) {   // cream eye patches
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), new THREE.MeshPhysicalNodeMaterial({ color: 0x1a1612, roughness: 0.15, clearcoat: 1 }));
      e.position.set(0.1 * sx, 0.05, -L * 0.5); this.body.add(e);
    }
    // hind wings: translucent membranes, folded away until flight
    const wingMat = new THREE.MeshPhysicalNodeMaterial({ color: 0x8a7050, roughness: 0.3, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
    for (const side of [-1, 1]) {
      const s = new THREE.Shape(); s.moveTo(0, 0); s.bezierCurveTo(0.25 * side, 0.1, 0.9 * side, 0.12, 1.05 * side, -0.05); s.bezierCurveTo(0.9 * side, -0.28, 0.35 * side, -0.32, 0, -0.06);
      const g = new THREE.ShapeGeometry(s, 10); g.rotateX(-Math.PI / 2);
      const w = new THREE.Mesh(g, wingMat); w.position.set(0.04 * side, 0.12, -0.1); w.visible = false;
      this.body.add(w);
      if (side < 0) this.wingL = w; else this.wingR = w;
    }
    // legs: tripod gait (L1,R2,L3 vs R1,L2,R3)
    const legMat = blackMat(0.45);
    const seg = (len, r) => { const g = new THREE.CylinderGeometry(r * 0.8, r, len, 6); g.translate(0, -len / 2, 0); return new THREE.Mesh(g, legMat); };
    for (let i = 0; i < 3; i++) for (const side of [-1, 1]) {
      const hip = new THREE.Group(); hip.position.set(0.12 * side, 0.02, -0.18 + i * 0.16);
      const femur = seg(0.22, 0.03); hip.add(femur);
      const knee = new THREE.Group(); knee.position.y = -0.22; femur.add(knee);
      knee.add(seg(0.2, 0.022));
      this.body.add(hip);
      this.legs.push({ hip, knee, side, idx: i });
    }
    // antennae: short and clubbed
    const antMat = blackMat(0.5);
    for (const sx of [-1, 1]) {
      const a = new THREE.Group(); a.position.set(0.07 * sx, 0.05, -L * 0.52);
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.14, 5).translate(0, 0.07, 0), antMat);
      const club = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), antMat); club.scale.set(1, 1.6, 1); club.position.y = 0.15;
      a.add(stalk, club); a.rotation.set(-1.1, 0, 0.5 * sx);
      this.body.add(a); this.antennae.push(a);
    }
    this.root.traverse(o => { if (o.isMesh) o.castShadow = true; });
  }

  /** speed in cm/s, flying 0..1, t in seconds */
  animate(dt: number, speed: number, flying: number, t: number) {
    this.gait += dt * speed * 3.2;               // ~16 steps/s at 5 cm/s
    this.open += (flying - this.open) * Math.min(1, dt * 10);
    const o = this.open;
    for (const L of this.legs) {
      const ph = this.gait + ((L.idx % 2 === 0) === (L.side < 0) ? 0 : Math.PI);
      const swing = Math.sin(ph), lift = Math.max(0, Math.cos(ph));
      const tuck = o;   // legs fold under in flight
      L.hip.rotation.set(swing * 0.5 * (1 - tuck) + tuck * 0.9, 0, L.side * (1.1 - lift * 0.35 * (1 - tuck) - tuck * 0.6));
      L.knee.rotation.set(0, 0, -L.side * (1.25 + tuck * 0.6));
    }
    // elytra lift and spread; hind wings beat (~85 Hz is a blur: show a fast, slightly random sweep)
    this.elyL.rotation.set(-o * 0.7, 0, o * 0.55);
    this.elyR.rotation.set(-o * 0.7, 0, -o * 0.55);
    const beat = Math.sin(t * 2 * Math.PI * 23.7) * 0.9;
    for (const [w, s] of [[this.wingL, -1], [this.wingR, 1]] as const) {
      w.visible = o > 0.3;
      w.rotation.set(0, 0, s * beat * o);
      w.scale.setScalar(0.6 + 0.4 * o);
    }
    for (const [i, a] of this.antennae.entries()) a.rotation.x = -1.1 + Math.sin(t * 3 + i * 2) * 0.12 + o * 0.4;
    this.body.position.y = 0.17 + Math.abs(Math.sin(this.gait)) * 0.006 * (1 - o);
  }
}

/**
 * First-person antennae: thin, tapered, ending in a 3-segment club, entering from the lower
 * outer corners of the view (where a coccinellid's antennae sit, below and beside the eyes).
 */
export class ViewModel {
  group = new THREE.Group();
  ants: THREE.Group[] = [];
  constructor(camera: THREE.Camera) {
    camera.add(this.group);
    const mat = new THREE.MeshStandardNodeMaterial({ color: 0x0d0a08, roughness: 0.7 });
    for (const sx of [-1, 1]) {
      const a = new THREE.Group();
      const pts = [0, 0.25, 0.5, 0.75, 1].map(t => new THREE.Vector3(0.004 * Math.sin(t * 3) * sx, t * 0.075, -0.006 * t * t));
      const curve = new THREE.CatmullRomCurve3(pts);
      const stalk = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.0016, 6), mat);
      a.add(stalk);
      for (let k = 0; k < 3; k++) {                       // the club
        const c = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), mat);
        const r = 0.0021 + k * 0.0006;
        c.scale.set(r, r * 1.9, r * 0.8);
        c.position.copy(curve.getPoint(1)).add(new THREE.Vector3(0, 0.004 + k * 0.0055, -0.001 * k));
        a.add(c);
      }
      a.position.set(0.062 * sx, -0.052, -0.05);
      a.rotation.set(-0.85, 0.25 * sx, -0.75 * sx);
      this.group.add(a); this.ants.push(a);
    }
  }
  animate(t: number, moving: number, flying: number, bob: number) {
    this.ants.forEach((a, i) => {
      const s = i ? 1 : -1;
      a.rotation.x = -0.85 + Math.sin(t * 2.1 + i) * 0.05 + moving * 0.06 + flying * 0.35 + bob * 0.5;
      a.rotation.z = -0.75 * s + Math.sin(t * 1.3 + i * 3) * 0.04 - flying * 0.15 * s;
    });
  }
}
