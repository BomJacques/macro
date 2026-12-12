// In-game HUD, kept sparse so the world carries the screen:
//  bottom centre: mode label, stamina ring, one-line control hint
//  bottom left:   health and energy bars
//  centre:        eat prompt and "+9 aphid" toasts; red edge flash when hurt; death screen.
export interface HudSurvival {
  health: number; energy: number; dead: boolean; deadFor: number; cause: string; reach: any;
  toast: string; toastT: number; hurtFlash: number; timeAlive: number; eaten: number;
}

export class Hud {
  el: HTMLDivElement; arc: SVGCircleElement; hintEl: HTMLDivElement; modeEl: HTMLDivElement; helpEl: HTMLDivElement;
  bars: HTMLDivElement; hpFill: HTMLDivElement; enFill: HTMLDivElement; enLabel: HTMLSpanElement;
  prompt: HTMLDivElement; toastEl: HTMLDivElement; hurtEl: HTMLDivElement; deathEl: HTMLDivElement; crosshair: HTMLDivElement;
  private deathShown = false;
  constructor() {
    const css = document.createElement('style');
    css.textContent = `
      #hud { position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%); display: flex; align-items: center; gap: 14px; z-index: 6; pointer-events: none;
             font: 600 12px/1.2 Inter, system-ui, sans-serif; letter-spacing: .04em; color: #f4efe2; text-shadow: 0 1px 6px #0009; }
      #hud svg { width: 34px; height: 34px; transform: rotate(-90deg); filter: drop-shadow(0 1px 4px #0008); }
      #hud .mode { font: 500 15px/1 Fraunces, Georgia, serif; letter-spacing: .01em; opacity: .9; min-width: 64px; text-align: right; }
      #hud .hint { opacity: .75; text-transform: uppercase; font-size: 10.5px; letter-spacing: .12em; }
      #bars { position: fixed; left: 22px; bottom: 24px; z-index: 6; pointer-events: none; display: grid; gap: 7px; width: 150px;
              font: 600 9.5px/1 Inter, system-ui, sans-serif; letter-spacing: .14em; text-transform: uppercase; color: #f4efe2cc; text-shadow: 0 1px 5px #000a; }
      #bars .row { display: grid; gap: 4px; }
      #bars .row span { display: flex; justify-content: space-between; }
      #bars .track { height: 4px; border-radius: 3px; background: #ffffff1f; overflow: hidden; box-shadow: 0 1px 4px #0006; }
      #bars .fill { height: 100%; border-radius: 3px; transition: width .25s, background .4s; }
      #help { position: fixed; right: 16px; top: 14px; z-index: 6; pointer-events: none; font: 11px/1.6 Inter, system-ui, sans-serif; color: #f4efe2cc;
              text-shadow: 0 1px 5px #000a; text-align: right; transition: opacity 1.2s; }
      #help b { font-weight: 600; color: #fff; }
      #crosshair { position: fixed; left: 50%; top: 50%; width: 3px; height: 3px; margin: -1.5px 0 0 -1.5px; border-radius: 50%; background: #fff8; z-index: 6; pointer-events: none; transition: all .2s; }
      #crosshair.food { width: 9px; height: 9px; margin: -4.5px 0 0 -4.5px; background: none; border: 1.5px solid #f2c14e; }
      #prompt { position: fixed; left: 50%; top: calc(50% + 22px); transform: translateX(-50%); z-index: 6; pointer-events: none;
                font: 600 10.5px/1 Inter, system-ui, sans-serif; letter-spacing: .14em; text-transform: uppercase; color: #f2c14e; text-shadow: 0 1px 6px #000c; opacity: 0; transition: opacity .2s; }
      #toast { position: fixed; left: 50%; top: calc(50% - 44px); transform: translateX(-50%); z-index: 6; pointer-events: none;
               font: 500 17px/1 Fraunces, Georgia, serif; color: #fff4d6; text-shadow: 0 1px 8px #000c; opacity: 0; }
      #hurt { position: fixed; inset: 0; z-index: 5; pointer-events: none; opacity: 0;
              background: radial-gradient(ellipse at center, transparent 45%, #8a0d0466 75%, #5a0500cc 100%); }
      #death { position: fixed; inset: 0; z-index: 9; display: none; place-items: center; text-align: center; color: #efe6d2;
               background: radial-gradient(ellipse at center, #120806cc, #040202f2); opacity: 0; transition: opacity 1.4s; cursor: pointer; }
      #death h1 { font: 400 46px/1.1 Fraunces, Georgia, serif; margin: 0 0 14px; letter-spacing: -.01em; }
      #death p { font: 13px/1.7 Inter, system-ui, sans-serif; opacity: .75; margin: 0; }
      #death .again { margin-top: 26px; font: 600 11px/1 Inter, system-ui, sans-serif; letter-spacing: .18em; text-transform: uppercase; opacity: .9; }
    `;
    document.head.appendChild(css);
    this.el = document.createElement('div'); this.el.id = 'hud';
    this.el.innerHTML = `<div class="mode"></div>
      <svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="none" stroke="#ffffff22" stroke-width="3"/>
      <circle class="st" cx="18" cy="18" r="15" fill="none" stroke="#f2c14e" stroke-width="3" stroke-linecap="round" stroke-dasharray="94.25" stroke-dashoffset="0"/></svg>
      <div class="hint"></div>`;
    document.body.appendChild(this.el);
    this.arc = this.el.querySelector('.st') as any;
    this.hintEl = this.el.querySelector('.hint') as any;
    this.modeEl = this.el.querySelector('.mode') as any;

    this.bars = document.createElement('div'); this.bars.id = 'bars';
    this.bars.innerHTML = `<div class="row"><span>Health</span><div class="track"><div class="fill hp"></div></div></div>
      <div class="row"><span><b style="font-weight:600">Energy</b><i class="enl" style="font-style:normal;opacity:.8"></i></span><div class="track"><div class="fill en"></div></div></div>`;
    document.body.appendChild(this.bars);
    this.hpFill = this.bars.querySelector('.hp') as any; this.enFill = this.bars.querySelector('.en') as any; this.enLabel = this.bars.querySelector('.enl') as any;

    this.helpEl = document.createElement('div'); this.helpEl.id = 'help';
    this.helpEl.innerHTML = `<b>Click</b> to look · <b>WASD</b> walk · <b>Shift</b> hurry<br><b>E</b> climb / let go · <b>Space</b> fly · <b>V</b> camera<br>
      <b>Click / R</b> eat aphids, pollen, seeds<br>Spiders hunt on the ground: climb or fly<br><b>M</b> sound · <b>T</b> pause time · <b>[ ]</b> ±1 hour`;
    document.body.appendChild(this.helpEl);
    this.crosshair = document.createElement('div'); this.crosshair.id = 'crosshair'; document.body.appendChild(this.crosshair);
    this.prompt = document.createElement('div'); this.prompt.id = 'prompt'; document.body.appendChild(this.prompt);
    this.toastEl = document.createElement('div'); this.toastEl.id = 'toast'; document.body.appendChild(this.toastEl);
    this.hurtEl = document.createElement('div'); this.hurtEl.id = 'hurt'; document.body.appendChild(this.hurtEl);
    this.deathEl = document.createElement('div'); this.deathEl.id = 'death'; document.body.appendChild(this.deathEl);
    setTimeout(() => (this.helpEl.style.opacity = '0.35'), 14000);
  }

  /** Keyboard hint -> the names of the on-screen buttons. */
  static touchHint(h: string) {
    return h.replace('W/S  climb   ·   A/D  circle', 'stick  climb / circle').replace('W  fly   ·   Space  climb   ·   C  descend', 'stick  steer  ·  Up / Down')
      .replace(/\bSpace  take off/, 'Fly  take off').replace(/\bSpace  (fly|flap)/, 'Fly').replace(/\bE  let go/, 'Let go').replace(/\bE  (climb|grab)/, 'Grab: $1');
  }
  update(b: { mode: string; stamina: number; hint: string }, s: HudSurvival | null, visible: boolean, touch = false) {
    const show = visible && !(s && s.dead);
    this.el.style.display = show ? 'flex' : 'none';
    this.bars.style.display = show && s ? 'grid' : 'none';
    this.crosshair.style.display = show ? 'block' : 'none';
    if (s) this.updateSurvival(s, show);
    if (!show) return;
    const label = b.mode === 'ground' ? 'walking' : b.mode === 'climb' ? 'climbing' : 'flying';
    if (this.modeEl.textContent !== label) this.modeEl.textContent = label;
    this.arc.style.strokeDashoffset = String(94.25 * (1 - b.stamina / 100));
    this.arc.style.stroke = b.stamina < 20 ? '#e8673c' : '#f2c14e';
    const hint = touch ? Hud.touchHint(b.hint) : b.hint;
    if (this.hintEl.textContent !== hint) this.hintEl.textContent = hint;
  }

  private updateSurvival(s: HudSurvival, show: boolean) {
    this.hpFill.style.width = s.health.toFixed(1) + '%';
    this.hpFill.style.background = s.health < 30 ? '#e8673c' : '#e9e1cf';
    this.enFill.style.width = s.energy.toFixed(1) + '%';
    this.enFill.style.background = s.energy < 15 ? '#e8673c' : '#9cc45a';
    const el = s.energy < 15 ? 'starving' : s.energy < 35 ? 'hungry' : '';
    if (this.enLabel.textContent !== el) this.enLabel.textContent = el;
    const food = show && s.reach;
    this.crosshair.classList.toggle('food', !!food);
    this.prompt.style.opacity = food ? '1' : '0';
    if (food) { const t = `${document.body.classList.contains('touch') ? 'Tap Eat' : 'Click / R'}  ·  ${s.reach.kind}`; if (this.prompt.textContent !== t) this.prompt.textContent = t; }
    this.toastEl.style.opacity = String(Math.min(1, s.toastT * 1.5));
    this.toastEl.style.transform = `translateX(-50%) translateY(${(-(1.6 - s.toastT) * 14).toFixed(1)}px)`;
    if (this.toastEl.textContent !== s.toast) this.toastEl.textContent = s.toast;
    this.hurtEl.style.opacity = String(Math.min(1, s.hurtFlash + (s.health < 25 && !s.dead ? 0.25 + 0.15 * Math.sin(performance.now() / 300) : 0)));
    // death screen
    if (s.dead && !this.deathShown) {
      this.deathShown = true;
      const m = Math.floor(s.timeAlive / 60), sec = Math.floor(s.timeAlive % 60);
      const title = s.cause === 'starvation' ? 'You starved' : s.cause === 'ants' ? 'The ants got you' : `Caught by ${s.cause}`;
      this.deathEl.innerHTML = `<div><h1>${title}</h1><p>Survived ${m}:${String(sec).padStart(2, '0')} · ate ${s.eaten} ${s.eaten === 1 ? 'thing' : 'things'}</p>
        <p class="again">${document.body.classList.contains('touch') ? 'Tap' : 'Click or press Enter'} to hatch again</p></div>`;
      this.deathEl.style.display = 'grid';
      requestAnimationFrame(() => (this.deathEl.style.opacity = '1'));
    } else if (!s.dead && this.deathShown) {
      this.deathShown = false; this.deathEl.style.opacity = '0'; setTimeout(() => { if (!this.deathShown) this.deathEl.style.display = 'none'; }, 1400);
    }
  }
}
