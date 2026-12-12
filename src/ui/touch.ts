// On-screen controls for tablets. They drive the same virtual key codes as the keyboard
// (KeyW/A/S/D, ShiftLeft, Space, KeyE, KeyR, KeyC, KeyV), so no controller needs to know about touch.
//
//  left half:   floating joystick, appears under the thumb; push to the rim to hurry
//  right half:  drag to look
//  right thumb: Fly (hold to climb while flying), Grab / let go, Eat, Down (while flying)
//  top right:   camera view, sound
import type { Input } from '../player/input';

export interface TouchState { mode: string; canGrab: boolean; canEat: boolean; dead: boolean; muted: boolean }

const LOOK_SENS = 1.5;       // touch pixels feel much shorter than mouse counts
const STICK_R = 62;          // joystick radius, CSS px

export class TouchControls {
  root: HTMLDivElement; active = false;
  private stick: HTMLDivElement; private knob: HTMLDivElement;
  private stickId: number | null = null; private stickO = { x: 0, y: 0 };
  private lookId: number | null = null; private lookP = { x: 0, y: 0 };
  private btn: Record<string, HTMLButtonElement> = {};
  private moveKeys = new Set<string>();

  constructor(private input: Input, private onMute: () => void) {
    const css = document.createElement('style');
    css.textContent = `
      #touch { position: fixed; inset: 0; z-index: 7; display: none; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
      body.touch #touch { display: block; }
      #touch .stick { position: absolute; width: ${STICK_R * 2}px; height: ${STICK_R * 2}px; margin: -${STICK_R}px 0 0 -${STICK_R}px; border-radius: 50%;
        border: 1.5px solid #ffffff40; background: radial-gradient(circle, #ffffff10, #0000001a 70%); opacity: .0; transition: opacity .25s; pointer-events: none; }
      #touch .stick.on { opacity: 1; }
      #touch .knob { position: absolute; left: 50%; top: 50%; width: 54px; height: 54px; margin: -27px 0 0 -27px; border-radius: 50%;
        background: #f4efe2cc; box-shadow: 0 2px 10px #0007; transition: background .2s; }
      #touch .knob.fast { background: #f2c14e; }
      #touch .ghost { position: absolute; left: calc(env(safe-area-inset-left) + 70px); bottom: calc(env(safe-area-inset-bottom) + 70px); width: 96px; height: 96px; border-radius: 50%;
        border: 1.5px dashed #ffffff30; pointer-events: none; transition: opacity .3s; }
      #touch button { position: absolute; border: 0; border-radius: 50%; color: #f4efe2; background: #1a1c14a8; box-shadow: 0 2px 12px #0006, inset 0 0 0 1.5px #ffffff2a;
        font: 600 11px/1.1 Inter, system-ui, sans-serif; letter-spacing: .1em; text-transform: uppercase; display: grid; place-items: center; padding: 0;
        -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); transition: transform .08s, background .2s, opacity .2s, box-shadow .2s; touch-action: none; }
      #touch button.down { transform: scale(.92); background: #f4efe244; }
      #touch button.hot { box-shadow: 0 2px 12px #0006, inset 0 0 0 2px #f2c14e; color: #f2c14e; }
      #touch button.off { opacity: .35; }
      #touch button.hide { opacity: 0; pointer-events: none; }
      #touch .fly  { width: 96px; height: 96px; right: calc(env(safe-area-inset-right) + 34px); bottom: calc(env(safe-area-inset-bottom) + 40px); font-size: 13px; }
      #touch .grab { width: 70px; height: 70px; right: calc(env(safe-area-inset-right) + 148px); bottom: calc(env(safe-area-inset-bottom) + 34px); }
      #touch .eat  { width: 70px; height: 70px; right: calc(env(safe-area-inset-right) + 128px); bottom: calc(env(safe-area-inset-bottom) + 122px); }
      #touch .dive { width: 62px; height: 62px; right: calc(env(safe-area-inset-right) + 50px); bottom: calc(env(safe-area-inset-bottom) + 152px); }
      #touch .view, #touch .mute { width: 44px; height: 44px; top: calc(env(safe-area-inset-top) + 14px); font-size: 9.5px; }
      #touch .view { right: calc(env(safe-area-inset-right) + 16px); }
      #touch .mute { right: calc(env(safe-area-inset-right) + 70px); }
      /* make room for the thumbs: HUD bars to the top left, help hidden, debug line off */
      body.touch #bars { bottom: auto; top: calc(env(safe-area-inset-top) + 18px); }
      body.touch #help, body.touch #dbg { display: none; }
      body.touch #hud { bottom: calc(env(safe-area-inset-bottom) + 18px); }
    `;
    document.head.appendChild(css);
    const root = this.root = document.createElement('div'); root.id = 'touch';
    root.innerHTML = `<div class="ghost"></div><div class="stick"><div class="knob"></div></div>`;
    document.body.appendChild(root);
    this.stick = root.querySelector('.stick') as HTMLDivElement; this.knob = root.querySelector('.knob') as HTMLDivElement;

    // buttons: hold = key held; tap = key pressed this frame
    const mk = (cls: string, label: string, code: string) => {
      const b = document.createElement('button'); b.className = cls; b.textContent = label; root.appendChild(b); this.btn[cls] = b;
      b.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); try { b.setPointerCapture(e.pointerId); } catch { /* synthetic or already-released pointer */ } b.classList.add('down');
        if (code === 'Mute') { this.onMute(); return; }
        if (!input.keys.has(code)) input.pressed.add(code); input.keys.add(code); });
      const up = (e: PointerEvent) => { e.preventDefault(); b.classList.remove('down'); if (code !== 'Mute') input.keys.delete(code); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
    };
    mk('fly', 'Fly', 'Space'); mk('grab', 'Grab', 'KeyE'); mk('eat', 'Eat', 'KeyR'); mk('dive', 'Down', 'KeyC');
    mk('view', 'View', 'KeyV'); mk('mute', 'Sound', 'Mute');

    root.addEventListener('pointerdown', e => this.down(e));
    root.addEventListener('pointermove', e => this.move(e));
    root.addEventListener('pointerup', e => this.up(e));
    root.addEventListener('pointercancel', e => this.up(e));
    // Safari: no pinch zoom, no double-tap zoom, no rubber-band scrolling
    for (const ev of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });
    document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

    // show the controls on the first touch; hide them again if a mouse takes over (iPad with a trackpad)
    addEventListener('pointerdown', e => { if (e.pointerType === 'touch') this.setActive(true); }, true);
    addEventListener('pointermove', e => { if (e.pointerType === 'mouse' && input.locked) this.setActive(false); }, true);
    if (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) this.setActive(true);
  }

  setActive(on: boolean) {
    if (this.active === on) return;
    this.active = on; document.body.classList.toggle('touch', on);
    if (!on) this.release();
  }

  private down(e: PointerEvent) {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    try { this.root.setPointerCapture(e.pointerId); } catch { /* see above */ }
    if (e.clientX < innerWidth * 0.45 && this.stickId === null) {
      this.stickId = e.pointerId; this.stickO = { x: e.clientX, y: e.clientY };
      this.stick.style.left = e.clientX + 'px'; this.stick.style.top = e.clientY + 'px'; this.stick.classList.add('on');
      (this.root.querySelector('.ghost') as HTMLElement).style.opacity = '0';
      this.setStick(0, 0);
    } else if (this.lookId === null) {
      this.lookId = e.pointerId; this.lookP = { x: e.clientX, y: e.clientY };
    }
  }
  private move(e: PointerEvent) {
    if (e.pointerId === this.stickId) this.setStick(e.clientX - this.stickO.x, e.clientY - this.stickO.y);
    else if (e.pointerId === this.lookId) {
      this.input.dx += (e.clientX - this.lookP.x) * LOOK_SENS;
      this.input.dy += (e.clientY - this.lookP.y) * LOOK_SENS;
      this.lookP = { x: e.clientX, y: e.clientY };
    }
  }
  private up(e: PointerEvent) {
    if (e.pointerId === this.stickId) { this.stickId = null; this.stick.classList.remove('on'); this.setStick(0, 0); }
    if (e.pointerId === this.lookId) this.lookId = null;
  }

  /** Joystick offset -> digital WASD (+ Shift at the rim). 8-way with a dead zone; diagonals at ±22.5° sectors. */
  private setStick(x: number, y: number) {
    const d = Math.hypot(x, y), k = Math.min(1, d / STICK_R);
    const cx = d > 0 ? (x / d) * k * STICK_R : 0, cy = d > 0 ? (y / d) * k * STICK_R : 0;
    this.knob.style.transform = `translate(${cx}px, ${cy}px)`;
    const want = new Set<string>();
    if (k > 0.22) {
      const a = Math.atan2(-y, x);   // 0 = right, pi/2 = up
      const s = Math.sin(a), c = Math.cos(a);
      if (s > 0.38) want.add('KeyW'); if (s < -0.38) want.add('KeyS');
      if (c > 0.38) want.add('KeyD'); if (c < -0.38) want.add('KeyA');
      if (k > 0.92) want.add('ShiftLeft');
    }
    this.knob.classList.toggle('fast', want.has('ShiftLeft'));
    for (const c of this.moveKeys) if (!want.has(c)) this.input.keys.delete(c);
    for (const c of want) if (!this.moveKeys.has(c)) { this.input.keys.add(c); this.input.pressed.add(c); }
    this.moveKeys = want;
  }
  private release() {
    this.setStick(0, 0); this.stickId = null; this.lookId = null;
    for (const c of ['Space', 'KeyE', 'KeyR', 'KeyC']) this.input.keys.delete(c);
  }

  /** Per frame: show only the buttons that make sense right now, highlight the ones that will do something. */
  update(s: TouchState) {
    if (!this.active) return;
    this.root.style.display = s.dead ? 'none' : '';
    const fly = s.mode === 'fly';
    this.btn.dive.classList.toggle('hide', !fly);
    this.btn.fly.textContent = fly ? 'Up' : 'Fly';
    this.btn.grab.textContent = s.mode === 'climb' ? 'Let go' : 'Grab';
    this.btn.grab.classList.toggle('hot', s.canGrab && s.mode !== 'climb');
    this.btn.grab.classList.toggle('off', !s.canGrab && s.mode !== 'climb');
    this.btn.eat.classList.toggle('hot', s.canEat);
    this.btn.eat.classList.toggle('off', !s.canEat);
    this.btn.mute.classList.toggle('off', s.muted);
  }
}
