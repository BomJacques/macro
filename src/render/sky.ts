// @ts-nocheck
import * as THREE from 'three/webgpu';
import { QUALITY } from './quality';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import {
  uniform, vec3, vec2, mix, max, dot, pow, normalize, positionWorld, positionLocal, cameraPosition, fog, densityFogFactor, float,
  smoothstep, floor, fract, hash, length, sin, abs, exp, mx_fractal_noise_float, cross,
} from 'three/tsl';
import { ATMOS, cloudLight } from './atmos';

const smooth = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;

/**
 * Night layer drawn just after the sky: stars (with twinkle), a faint Milky Way band, and the moon
 * (disc with maria and a soft halo). Fades in as the sun goes down.
 */
function nightSkyMaterial(night: any) {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
  m.fog = false;
  const d = normalize(positionLocal);
  // stars: a jittered point per cell on a 3D grid of directions
  const g = d.mul(260.0);
  const cell = floor(g);
  const h = hash(cell.x.add(cell.y.mul(157.0)).add(cell.z.mul(113.0)));
  const h2 = hash(cell.x.mul(3.1).add(cell.y.mul(17.0)).add(cell.z.mul(31.0)));
  const jitter = vec3(h, h2, fract(h.add(h2).mul(7.0))).mul(0.7).add(0.15);
  const r = length(fract(g).sub(jitter));
  const mag = pow(h2, 6.0);                                          // most stars faint, a few bright
  const star = smoothstep(0.09, 0.0, r).mul(smoothstep(0.88, 0.95, h)).mul(mag.mul(6.0).add(0.4));
  const tw = sin(ATMOS.time.mul(h.mul(9.0).add(2.0)).add(h2.mul(40.0))).mul(0.35).add(0.75);
  const tint = mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.85, 0.65), h);
  // Milky Way: a soft band around a tilted great circle
  const band = smoothstep(0.32, 0.0, abs(dot(d, normalize(vec3(0.35, 0.55, 0.76)))));
  const mw = band.mul(mx_fractal_noise_float(d.mul(9.0), 4).mul(0.5).add(0.5)).mul(0.035);
  // moon
  const md = ATMOS.moonDir;
  const cosA = dot(d, md);
  const R = float(0.0095);                                            // ~0.55 degrees across
  const ang = max(float(1).sub(cosA), 0.0).mul(2.0).sqrt();
  const disc = smoothstep(R, R.mul(0.93), ang);
  const right = normalize(cross(md, vec3(0, 1, 0)));
  const up = cross(right, md);
  const uv2 = vec2(dot(d, right), dot(d, up)).div(R);
  const maria = mx_fractal_noise_float(vec3(uv2.mul(1.6), 3.0), 3).mul(0.5).add(0.5);
  const moonCol = vec3(1.0, 0.97, 0.9).mul(smoothstep(0.35, 0.75, maria).mul(-0.35).add(1.0)).mul(2.2);
  const halo = exp(ang.div(R).mul(-0.35)).mul(0.05).add(exp(ang.mul(-9.0)).mul(0.02));
  const above = smoothstep(-0.02, 0.04, d.y);
  const moonUp = smoothstep(-0.05, 0.05, md.y);
  const col = tint.mul(star).mul(tw).mul(above).add(vec3(0.6, 0.65, 0.8).mul(mw).mul(above))
    .mul(float(1).sub(disc))
    .add(moonCol.mul(disc).add(vec3(0.55, 0.62, 0.8).mul(halo)).mul(moonUp));
  m.colorNode = col.mul(night).add(vec3(0.0025, 0.004, 0.009).mul(night).mul(above));
  return m;
}

/**
 * Sky, sun and moon, cascaded shadows, image-based light, clouds (sky + ground shadows), fog and
 * eye adaptation. `hours` drives everything (6 = sunrise, 12 = noon, 18 = sunset); it advances at
 * `timeScale` game hours per real second unless `paused`.
 */
export class SkySystem {
  sky: SkyMesh; envSky: SkyMesh; envScene = new THREE.Scene();
  sun: THREE.DirectionalLight; hemi: THREE.HemisphereLight; csm: CSMShadowNode;
  night: THREE.Mesh; uNight = uniform(0);
  sunDir = new THREE.Vector3(); moonDir = new THREE.Vector3(); lightDir = new THREE.Vector3();
  uHaze = uniform(new THREE.Color(0.6, 0.7, 0.8));
  uFogDensity = uniform(0.00015);  // 50% at ~55 m: clear morning air
  fogColor: any;
  hours = 7.4;
  timeScale = 1 / 60;   // 1 game hour per real minute: a full day in 24 minutes
  paused = false;
  exposureDay = 0.85; exposureNight = 3.0;
  private pmrem: THREE.PMREMGenerator; private envRT: any = null; private lastEnvHours = -99;

  constructor(private renderer: THREE.WebGPURenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    const mkSky = (scale: number) => {
      const s = new SkyMesh();
      s.scale.setScalar(scale);
      s.turbidity.value = 3.2; s.rayleigh.value = 1.6; s.mieCoefficient.value = 0.004; s.mieDirectionalG.value = 0.86;
      (s.material as any).fog = false;
      (s.material as any).depthTest = false;
      s.renderOrder = -1000;
      s.frustumCulled = false;
      return s;
    };
    this.sky = mkSky(50000); scene.add(this.sky);
    this.sky.cloudDensity.value = 0.55;
    this.sky.cloudSpeed.value = 0.00004;
    this.envSky = mkSky(50); this.envScene.add(this.envSky);

    this.night = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), nightSkyMaterial(this.uNight));
    this.night.scale.setScalar(40000);
    this.night.renderOrder = -999;
    this.night.frustumCulled = false;
    scene.add(this.night);

    // one key light: the sun by day, the moon by night (swapped while both are ~0 at twilight)
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(QUALITY.shadowMap);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 20000;
    // colour x intensity x cloud shadow, evaluated per fragment: passing clouds dim the direct light only
    this.sun.colorNode = ATMOS.lightColor.mul(cloudLight(positionWorld));
    this.csm = new CSMShadowNode(this.sun, {
      cascades: QUALITY.shadowSplits.length, maxFar: QUALITY.shadowSplits.at(-1), lightMargin: 4000,   // margin covers 20-30 m tall trees
      customSplitsCallback: (n: number, near: number, far: number, breaks: number[]) => { for (const s of QUALITY.shadowSplits) breaks.push(s / far); },
    });
    this.csm.fade = true;
    (this.sun.shadow as any).shadowNode = this.csm;
    scene.add(this.sun); scene.add(this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbfd6ff, 0x3a3018, 0.35);
    scene.add(this.hemi);

    this.pmrem = new THREE.PMREMGenerator(renderer);

    // atmospheric perspective: haze tinted toward the key light (in-scattering)
    const viewDir = normalize(positionWorld.sub(cameraPosition));
    const scatter = pow(max(dot(viewDir, ATMOS.lightDir), 0.0), 6.0);
    const fogCol = mix(this.uHaze as any, (ATMOS.lightColor as any).mul(0.4), scatter.mul(0.65));
    this.fogColor = fogCol;
    scene.fogNode = fog(fogCol, densityFogFactor(this.uFogDensity));
    this.update(0, true);
  }

  /** Jump to a time of day (hours, 0-24). */
  setHours(h: number) { this.hours = ((h % 24) + 24) % 24; this.update(0, true); }

  update(dt: number, force = false) {
    if (!this.paused) this.hours = (this.hours + dt * this.timeScale) % 24;
    ATMOS.time.value += dt;
    const h = this.hours;
    // sun path: rises ~6, sets ~18, max elevation 62 degrees, below the horizon at night
    const dayT = (h - 6) / 12;
    const elev = Math.sin(Math.PI * dayT) * THREE.MathUtils.degToRad(62) - THREE.MathUtils.degToRad(2);
    const az = THREE.MathUtils.degToRad(100 + 160 * dayT);
    this.sunDir.set(Math.cos(elev) * Math.cos(az), Math.sin(elev), Math.cos(elev) * Math.sin(az)).normalize();
    // moon roughly opposite, on a slightly tilted path
    this.moonDir.copy(this.sunDir).negate().applyAxisAngle(new THREE.Vector3(1, 0, 0), 0.35).normalize();
    ATMOS.sunDir.value.copy(this.sunDir);
    ATMOS.moonDir.value.copy(this.moonDir);
    this.sky.sunPosition.value.copy(this.sunDir);
    this.envSky.sunPosition.value.copy(this.sunDir);
    this.sky.cloudCoverage.value = ATMOS.cover.value;
    this.envSky.cloudCoverage.value = ATMOS.cover.value;

    const es = this.sunDir.y;
    const day = smooth(es, -0.12, 0.08);                  // 0 night .. 1 day, through civil twilight
    ATMOS.day.value = day;
    this.uNight.value = 1 - smooth(es, -0.16, -0.02);

    // key light
    const k = smooth(Math.max(0, es), 0.02, 0.45);        // warm low sun -> white high sun
    let col: THREE.Color, inten: number;
    if (es > -0.03) {
      this.lightDir.copy(this.sunDir);
      col = new THREE.Color(1.0, 0.55, 0.25).lerp(new THREE.Color(1.0, 0.96, 0.9), k);
      inten = 3.4 * smooth(es, -0.02, 0.12);
    } else {
      this.lightDir.copy(this.moonDir);
      col = new THREE.Color(0.55, 0.66, 1.0);
      inten = 0.9 * smooth(-es, 0.04, 0.2) * smooth(this.moonDir.y, 0.02, 0.2);   // 'day for night': legible blue moonlight
    }
    ATMOS.lightDir.value.copy(this.lightDir);
    ATMOS.lightColor.value.copy(col).multiplyScalar(inten);
    this.sun.color.copy(col);

    // ambient: sky dome by day, deep blue at night
    this.hemi.color.setRGB(lerp(0.12, 0.55 + 0.2 * k, day), lerp(0.16, 0.68 + 0.1 * k, day), lerp(0.3, 0.9, day));
    this.hemi.groundColor.setRGB(0.16 * day + 0.02, 0.14 * day + 0.02, 0.06 * day + 0.03);
    const twilight = smooth(es, -0.14, 0.0) * (1 - smooth(es, 0.0, 0.2));
    // sky-dome fill: carries the scene through twilight (no direct light) and the night
    this.hemi.intensity = lerp(0.42, 0.05 + 0.1 * k, day) + 0.45 * twilight;
    // meadow air: warm-grey with a touch of green (pollen, light filtered through leaves), cooler at noon
    this.uHaze.value.setRGB(0.64 + 0.12 * (1 - k) + 0.15 * twilight, 0.68 + 0.03 * k, 0.66 + 0.08 * k)
      .multiplyScalar((0.5 + 0.5 * k) * lerp(0.035, 1, day));

    // eye adaptation: open up at night so moonlight reads, without turning night into day
    const targetExp = lerp(this.exposureNight, this.exposureDay, day);
    this.renderer.toneMappingExposure += (targetExp - this.renderer.toneMappingExposure) * (force ? 1 : Math.min(1, dt * 1.5));

    // clouds drift with a slow high-altitude wind (~6 m/s)
    ATMOS.cloudDrift.value.x -= dt * 600; ATMOS.cloudDrift.value.y -= dt * 250;

    // key light placed relative to camera; CSM fits cascades
    this.sun.position.copy(this.camera.position).addScaledVector(this.lightDir, 4000);
    this.sun.target.position.copy(this.camera.position);
    this.sun.target.updateMatrixWorld();
    this.night.position.copy(this.camera.position);

    if (force || Math.abs(h - this.lastEnvHours) > 0.25) {
      if (this.envRT) this.envRT.dispose();
      this.envRT = this.pmrem.fromScene(this.envScene as any, 0, 0.1, 200);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = (0.07 + 0.06 * k) * lerp(0.15, 1, day);
      this.lastEnvHours = h;
    }
  }
}
