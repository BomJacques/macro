import * as THREE from 'three/webgpu';
import { createRenderer } from './render/renderer';
import { SkySystem } from './render/sky';
import { Pipeline } from './render/pipeline';
import { Terrain } from './world/terrain';
import { Rocks } from './world/rocks';
import { SPAWN } from './world/world';
import { DevCam, SHOTS } from './player/devcam';
import { Input } from './player/input';
import { Beetle } from './player/beetle';
import { buildHeightfield } from './world/heightfield';
import { Grit } from './world/grit';
import { ENV, Grass } from './world/grass';
import { Flora, stalks, foods } from './world/flora';
import { Hud } from './ui/hud';
import { Water } from './world/water';
import { ATMOS } from './render/atmos';
import { Survival } from './player/survival';
import { Creatures } from './world/fauna/creatures';
import { Ambient } from './world/fauna/ambient';
import { SoundScape } from './audio/audio';
import { POND } from './world/world';
import { TouchControls } from './ui/touch';
import { GroundFeatures } from './world/ground';
import { Litter } from './world/litter';
import { QUALITY } from './render/quality';
import { cullFlora } from './world/flora';

const $ = (id: string) => document.getElementById(id)!;
const status = (t: string, f?: number) => { $('status').textContent = t; if (f !== undefined) ($('bar').firstElementChild as HTMLElement).style.width = (f * 100).toFixed(0) + '%'; };
const tick = () => new Promise(r => setTimeout(r, 0));

async function boot() {
  const { renderer, backend } = await createRenderer($('app'));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.02, 80000);
  camera.position.set(SPAWN.x, 2, SPAWN.z);
  scene.add(camera);

  status('Raising rocks…', 0.1); await tick();
  const rocks = new Rocks(scene);
  status('Growing trees…', 0.12); await tick();
  const flora = new Flora(scene);
  status('Digging ant nests and dropping leaves…', 0.14); await tick();
  const ground = new GroundFeatures(scene);
  const litter = new Litter(scene);
  status('Surveying the meadow…', 0.15); await tick();
  await buildHeightfield(f => status('Surveying the meadow…', 0.15 + f * 0.45));
  status('Planting clover and dandelions…', 0.6); await tick();
  flora.plants();
  const grit = new Grit(scene);
  const grass = new Grass(scene, QUALITY);
  status('Shaping terrain…', 0.65); await tick();
  const terrain = new Terrain(scene);
  terrain.prime(camera.position.x, camera.position.z);
  status('Lighting the sky…', 0.8); await tick();
  const sky = new SkySystem(renderer, scene, camera);
  const pipeline = new Pipeline(renderer, scene, camera);
  // (focus hook installed after the beetle exists, below)
  status('Filling the pond…', 0.9); await tick();
  const water = new Water(scene, camera);
  scene.traverse(o => { if (o.userData.clutter) water.hideInReflection.push(o); });

  const input = new Input(renderer.domElement);
  const dev = new DevCam(camera, input);
  const beetle = new Beetle(scene, camera, input, grass);

  beetle.spawn(SPAWN.x + 4, SPAWN.z + 6, 2.64);   // facing the morning sun and the oak
  const hud = new Hud();

  // ---- gameplay: survival, creatures, sound
  status('Waking the spiders…', 0.95); await tick();
  const sound = new SoundScape();
  addEventListener('pointerdown', () => sound.start());
  addEventListener('keydown', () => sound.start());
  const survival = new Survival(beetle, { onEat: k => sound.eat(k), onHurt: a => sound.hurt(a), onDeath: () => sound.death() });
  const creatures = new Creatures(scene);
  const ambient = new Ambient(scene);
  const game = { hurt: (a: number, c: string) => survival.damage(a, c), threat: (_c: any, w: string) => sound.threat(w) };
  // what the creatures see: the beetle, or nothing while the free camera is in use
  const player = {
    get pos() { return beetle.pos; }, get mode() { return beetle.mode; }, get speed() { return beetle.speed; },
    get dead() { return survival.dead || dev.enabled; },
  };
  const respawn = () => { if (survival.dead && survival.deadFor > 1.2) survival.respawn(() => beetle.spawn(SPAWN.x + 4, SPAWN.z + 6, 2.64)); };
  hud.deathEl.addEventListener('click', respawn);
  // focus: a hunting spider in view wins (rack focus onto the threat); otherwise the bug in third person; otherwise autofocus
  pipeline.focusTarget = () => {
    if (dev.enabled) return 0;
    const sd = creatures.huntingInView(camera);
    if (sd > 0) return sd;
    return beetle.view === 'third' ? camera.position.distanceTo(beetle.pos) : 0;
  };
  const touch = new TouchControls(input, () => sound.setMuted(!sound.muted));
  /** One gameplay step (shared by the render loop and the fixed-step test harness). */
  const step = (dt: number) => {
    ENV.time.value += dt;
    if (dev.enabled) { dev.update(dt); beetle.vm.group.visible = false; }
    else { beetle.frozen = survival.dead; beetle.update(dt); }
    survival.update(dt, !dev.enabled && (input.hit('Mouse0') || input.hit('KeyR')));
    creatures.update(dt, player, game, camera.position);
    ambient.update(dt, player, game, camera.position);
    input.endFrame();
  };

  const play = () => { dev.enabled = false; };
  const api: any = (window as any).__game = {
    flora, stalks, foods, water, ATMOS, pipeline, grass, ENV, scene, camera, renderer, sky, terrain, dev, rocks, beetle, input, THREE,
    survival, creatures, ambient, sound, ground, litter, respawn, touch, QUALITY,
    shot: (n: string) => dev.shot(n), play, ao: (on: boolean) => pipeline.setAO(on),
    setHours: (h: number) => sky.setHours(h),
    /** Dev: step the beetle with a fixed timestep, holding `keys` and tapping `hits` on the first frame. */
    sim(sec: number, keys: string[] = [], hits: string[] = []) {
      dev.enabled = false;
      const n = Math.round(sec * 60);
      for (let i = 0; i < n; i++) { keys.forEach(k => input.keys.add(k)); if (i === 0) hits.forEach(k => input.pressed.add(k)); step(1 / 60); }
      keys.forEach(k => input.keys.delete(k));
    },
    /** Dev: render a few frames at the current camera and save screenshots/<name>.jpg via the Vite dev server. */
    async capture(name: string) {
      renderer.setAnimationLoop(null);
      for (let i = 0; i < 40; i++) terrain.update(camera.position.x, camera.position.z);
      grass.update(camera.position); grit.update(camera.position); sky.update(0); water.update(); hud.update(beetle, survival, !dev.enabled, touch.active);
      for (let i = 0; i < 4; i++) { pipeline.render(); await new Promise(r => setTimeout(r, 50)); }
      pipeline.render();
      const url = renderer.domElement.toDataURL('image/jpeg', 0.9);
      renderer.setAnimationLoop(loop);
      const r = await fetch('/__shot?name=' + encodeURIComponent(name), { method: 'POST', body: url });
      return r.ok ? name : 'failed ' + r.status;
    },
  };
  const shotKeys = ['sun', 'boulder', 'high', 'oak', 'dandelion', 'oakfar'];
  addEventListener('keydown', e => {
    const n = Number(e.code.replace('Digit', ''));
    if (n >= 1 && n <= shotKeys.length && SHOTS[shotKeys[n - 1]]) dev.shot(shotKeys[n - 1]);
    if (e.code === 'KeyF') { if (dev.enabled) play(); else dev.takeOver(); }
    // time of day: T pause/resume, [ and ] step one hour back/forward
    if (e.code === 'KeyT') sky.paused = !sky.paused;
    if (e.code === 'KeyM') sound.setMuted(!sound.muted);
    if (e.code === 'Enter') respawn();
    if (e.code === 'BracketLeft') sky.setHours(sky.hours - 1);
    if (e.code === 'BracketRight') sky.setHours(sky.hours + 1);
  });
  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

  status('Ready', 1);
  $('loading').style.opacity = '0'; setTimeout(() => $('loading').remove(), 900);

  const clock = new THREE.Clock();
  let fpsT = 0, frames = 0, fps = 0;
  const loop = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    step(dt);
    const focus = dev.enabled ? camera.position : beetle.pos;
    terrain.update(focus.x, focus.z);
    grit.update(camera.position);
    grass.update(camera.position);
    sky.update(dt);
    water.update();
    hud.update(beetle, survival, !dev.enabled, touch.active);
    touch.update({ mode: beetle.mode, canGrab: /E {2}(climb|grab)/.test(beetle.hint), canEat: !!survival.reach, dead: survival.dead, muted: sound.muted });
    QUALITY.adapt(renderer, dt);
    cullFlora(camera.position);
    sound.gnats(ambient.gnats.level);
    const dz = creatures.danger(beetle.pos);
    const hunting = dz.state === 'stalk' || dz.state === 'crouch' || dz.state === 'charge';
    sound.update(dt, {
      day: ATMOS.day.value as number, wind: ENV.windStrength.value as number, mode: beetle.mode, thrusting: beetle.thrusting,
      speed: beetle.speed, flySpeed: beetle.vel.length(), dead: survival.dead,
      onWater: beetle.mode === 'ground' && Math.abs(beetle.pos.y - POND.y) < 0.01,
      danger: hunting && !dev.enabled ? Math.max(0, 1 - dz.d / 60) : 0, charging: dz.state === 'charge',
    });
    pipeline.render();
    frames++; fpsT += dt; if (fpsT > 0.5) { fps = frames / fpsT; frames = 0; fpsT = 0; }
    $('dbg').textContent = `${backend} · ${fps.toFixed(0)} fps · ${(renderer.info.render as any).triangles?.toLocaleString?.() ?? ''} tris\n${dev.enabled ? 'free camera' : beetle.mode} · ${String(Math.floor(sky.hours)).padStart(2, '0')}:${String(Math.floor((sky.hours % 1) * 60)).padStart(2, '0')}${sky.paused ? ' (paused)' : ''} · pos ${camera.position.x.toFixed(1)}, ${camera.position.y.toFixed(1)}, ${camera.position.z.toFixed(1)} cm`;
    api.fps = fps;
  };
  renderer.setAnimationLoop(loop);
}
boot().catch(e => { console.error(e); status('Error: ' + e.message); });
