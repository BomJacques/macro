// Procedural soundscape (Web Audio, no samples): wind and grass rustle, birdsong by day, crickets at night,
// wingbeats, footsteps, chewing, and a heartbeat / string swell when a spider hunts you.
// Everything is synthesised from noise buffers, oscillators and filters.

type Ctx = AudioContext;
const rand = (a: number, b: number) => a + (b - a) * Math.random();

export interface AudioState {
  day: number;              // 0 night .. 1 day
  wind: number;             // wind strength 0..1+
  mode: string;             // ground | climb | fly
  thrusting: boolean;
  speed: number;            // ground speed cm/s
  flySpeed: number;         // air speed cm/s
  onWater: boolean;
  danger: number;           // 0 calm .. 1 spider about to strike
  charging: boolean;
  dead: boolean;
}

export class SoundScape {
  ctx: Ctx | null = null;
  master!: GainNode; reverb!: ConvolverNode; wet!: GainNode;
  private noise!: AudioBuffer; private brown!: AudioBuffer;
  private windG!: GainNode; private windF!: BiquadFilterNode; private rustleG!: GainNode; private rustleF!: BiquadFilterNode;
  private wingG!: GainNode; private wingOsc!: OscillatorNode; private wingOsc2!: OscillatorNode; private wingF!: BiquadFilterNode; private glideG!: GainNode;
  private dreadG!: GainNode; private dreadOsc: OscillatorNode[] = [];
  private t = 0; private nextBird = 2; private nextCricket = 0; private nextBeat = 0; private stepPhase = 0;
  private crickets = Array.from({ length: 5 }, () => ({ rate: rand(0.45, 0.8), pan: rand(-0.9, 0.9), f: rand(4300, 5000), next: rand(0, 1), vol: rand(0.3, 1) }));
  muted = false;
  volume = 0.8;

  /** Audio can only start after a user gesture; call from any click/keydown. */
  start() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume(); return; }
    const ctx = this.ctx = new AudioContext();
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 4;
    this.master = ctx.createGain(); this.master.gain.value = this.volume;
    this.master.connect(comp).connect(ctx.destination);
    // buffers
    const sr = ctx.sampleRate, len = sr * 2;
    this.noise = ctx.createBuffer(1, len, sr);
    const w = this.noise.getChannelData(0); for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;
    this.brown = ctx.createBuffer(1, len, sr);
    const b = this.brown.getChannelData(0); let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = last * 3.5; }
    // outdoor reverb: a short, bright, sparse tail (open meadow, a few trees)
    this.reverb = ctx.createConvolver();
    const ir = ctx.createBuffer(2, sr * 1.8, sr);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3.2) * (i < sr * 0.01 ? 0 : 1); }
    this.reverb.buffer = ir;
    this.wet = ctx.createGain(); this.wet.gain.value = 0.28;
    this.reverb.connect(this.wet).connect(this.master);

    // wind: brown noise, low-passed; at 7 mm tall the wind is a constant soft roar with gusts
    const wsrc = this.loop(this.brown);
    this.windF = ctx.createBiquadFilter(); this.windF.type = 'lowpass'; this.windF.frequency.value = 500; this.windF.Q.value = 0.4;
    this.windG = ctx.createGain(); this.windG.gain.value = 0;
    wsrc.connect(this.windF).connect(this.windG).connect(this.master);
    // grass rustle: band-passed white noise, amplitude follows gusts
    const rsrc = this.loop(this.noise);
    this.rustleF = ctx.createBiquadFilter(); this.rustleF.type = 'bandpass'; this.rustleF.frequency.value = 4200; this.rustleF.Q.value = 0.7;
    this.rustleG = ctx.createGain(); this.rustleG.gain.value = 0;
    rsrc.connect(this.rustleF).connect(this.rustleG).connect(this.master);
    this.rustleG.connect(this.reverb);

    // wings: a ladybird beats its hind wings ~85 Hz; a buzzy saw pair through a resonant band-pass
    this.wingOsc = ctx.createOscillator(); this.wingOsc.type = 'sawtooth'; this.wingOsc.frequency.value = 85;
    this.wingOsc2 = ctx.createOscillator(); this.wingOsc2.type = 'triangle'; this.wingOsc2.frequency.value = 170.6;
    this.wingF = ctx.createBiquadFilter(); this.wingF.type = 'bandpass'; this.wingF.frequency.value = 600; this.wingF.Q.value = 1.2;
    this.wingG = ctx.createGain(); this.wingG.gain.value = 0;
    this.wingOsc.connect(this.wingF); this.wingOsc2.connect(this.wingF);
    // flutter: amplitude modulation from noise gives the papery wing texture
    const flut = this.loop(this.noise); const flF = ctx.createBiquadFilter(); flF.type = 'lowpass'; flF.frequency.value = 40;
    // (modulate a separate stage, so the wing gain itself can go fully silent)
    const mod = ctx.createGain(); mod.gain.value = 0.75;
    const flG = ctx.createGain(); flG.gain.value = 0.35; flut.connect(flF).connect(flG).connect(mod.gain);
    this.wingF.connect(mod).connect(this.wingG).connect(this.master);
    this.wingOsc.start(); this.wingOsc2.start();
    // glide whoosh
    const gsrc = this.loop(this.noise); const gF = ctx.createBiquadFilter(); gF.type = 'bandpass'; gF.frequency.value = 900; gF.Q.value = 0.5;
    this.glideG = ctx.createGain(); this.glideG.gain.value = 0; gsrc.connect(gF).connect(this.glideG).connect(this.master);

    // dread: three detuned low saws (minor second cluster) swell when a spider hunts
    this.dreadG = ctx.createGain(); this.dreadG.gain.value = 0;
    const dF = ctx.createBiquadFilter(); dF.type = 'lowpass'; dF.frequency.value = 700;
    for (const f of [55, 58.3, 82.4]) { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.connect(dF); o.start(); this.dreadOsc.push(o); }
    dF.connect(this.dreadG).connect(this.master); this.dreadG.connect(this.reverb);
  }

  private loop(buf: AudioBuffer) {
    const s = this.ctx!.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = 0; s.loopEnd = buf.duration;
    s.start(0, Math.random() * buf.duration); return s;
  }
  private ramp(p: AudioParam, v: number, tc = 0.1) { p.setTargetAtTime(v, this.ctx!.currentTime, tc); }

  /** A short filtered noise burst (clicks, steps, crunches). */
  private burst(dur: number, f: number, q: number, gain: number, type: BiquadFilterType = 'bandpass', pan = 0, when = 0, toVerb = 0) {
    const ctx = this.ctx!; const t0 = ctx.currentTime + when;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.002); g.gain.exponentialRampToValueAtTime(1e-4, t0 + dur);
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    s.connect(fl).connect(g).connect(p).connect(this.master);
    if (toVerb) { const v = ctx.createGain(); v.gain.value = toVerb; p.connect(v).connect(this.reverb); }
    s.start(t0, Math.random() * 1.5); s.stop(t0 + dur + 0.05);
  }
  private tone(f0: number, f1: number, dur: number, gain: number, pan: number, when = 0, type: OscillatorType = 'sine', verb = 0.6) {
    const ctx = this.ctx!; const t0 = ctx.currentTime + when;
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.01, dur * 0.2)); g.gain.exponentialRampToValueAtTime(1e-4, t0 + dur);
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    o.connect(g).connect(p).connect(this.master);
    if (verb) { const v = ctx.createGain(); v.gain.value = verb; p.connect(v).connect(this.reverb); }
    o.start(t0); o.stop(t0 + dur + 0.05);
  }

  // ------------------------------------------------------------ one-shots
  /** Distant songbird phrase: a few fast frequency sweeps, far away (quiet, reverberant). */
  private bird() {
    const pan = rand(-1, 1), base = rand(2400, 4200), n = 2 + Math.floor(rand(0, 6)), vol = rand(0.012, 0.035);
    const kind = Math.random();
    let t = 0;
    for (let i = 0; i < n; i++) {
      const d = rand(0.05, 0.16);
      if (kind < 0.4) this.tone(base * rand(1, 1.3), base * rand(0.6, 0.85), d, vol, pan, t, 'sine', 1.2);            // down-slur
      else if (kind < 0.75) this.tone(base * 0.8, base * rand(1.2, 1.6), d * 0.7, vol, pan, t, 'sine', 1.2);           // up-chirp
      else { this.tone(base, base * 1.02, 0.03, vol, pan, t, 'triangle', 1.2); this.tone(base * 1.5, base * 1.45, 0.03, vol * 0.8, pan, t + 0.04, 'sine', 1.2); }  // tik-tik
      t += d + rand(0.02, 0.09);
    }
  }
  /** Field cricket: three 4.5 kHz pulses per chirp. */
  private chirp(c: any, vol: number) {
    for (let k = 0; k < 3; k++) this.tone(c.f, c.f * 0.995, 0.022, vol * c.vol, c.pan, k * 0.045, 'sine', 0.5);
  }
  step(onWater: boolean, climbing = false) {
    if (!this.ctx) return;
    if (onWater) this.tone(rand(900, 1300), rand(400, 600), 0.05, 0.02, rand(-0.3, 0.3), 0, 'sine', 0.2);       // tiny surface-film plip
    else this.burst(climbing ? 0.03 : 0.018, climbing ? rand(2500, 3500) : rand(3500, 6000), 2.5, climbing ? 0.03 : 0.05, 'bandpass', rand(-0.3, 0.3));
  }
  eat(kind: string) {
    if (!this.ctx) return;
    const n = kind === 'pollen' ? 2 : 4;
    for (let i = 0; i < n; i++) this.burst(0.04, rand(1500, 3200), 1.5, kind === 'pollen' ? 0.06 : 0.12, 'bandpass', rand(-0.15, 0.15), i * rand(0.06, 0.1));
    if (kind === 'aphid') this.tone(320, 180, 0.08, 0.05, 0, 0.02, 'sine', 0);   // soft squish
  }
  hurt(amount: number) {
    if (!this.ctx) return;
    this.tone(140, 45, 0.35, Math.min(0.5, 0.15 + amount / 120), 0, 0, 'sine', 0.4);
    this.burst(0.25, 800, 0.6, 0.25, 'lowpass', 0, 0, 0.5);
  }
  death() {
    if (!this.ctx) return;
    this.tone(110, 30, 2.5, 0.35, 0, 0, 'sawtooth', 0.8);
    this.tone(220, 55, 3.0, 0.12, 0, 0.1, 'triangle', 1.0);
  }
  threat(what: string) {
    if (!this.ctx) return;
    if (what === 'charge') { this.burst(0.5, 300, 0.8, 0.35, 'lowpass', 0, 0, 0.6); this.tone(90, 60, 0.6, 0.25, 0, 0, 'sawtooth', 0.6); }
    else if (what === 'bird') this.birdCall(0.5, 0.06);
    else if (what === 'dive') { this.birdCall(0.9, 0.16); this.burst(1.2, 600, 0.5, 0.3, 'bandpass', 0, 0.3, 0.4); this.tone(70, 45, 1.0, 0.25, 0, 0, 'sawtooth', 0.6); }
    else if (what === 'ant') for (let i = 0; i < 6; i++) this.burst(0.015, rand(5000, 8000), 3, 0.05, 'bandpass', rand(-0.5, 0.5), i * 0.03);
  }

  /** A loud, close songbird call: a burst of sharp descending notes. */
  birdCall(near: number, vol: number) {
    if (!this.ctx) return;
    const pan = rand(-0.6, 0.6), base = rand(3200, 4200);
    for (let i = 0; i < 5; i++) this.tone(base * (1.2 - i * 0.05), base * (0.75 - i * 0.03), 0.07, vol * (1 - i * 0.1), pan, i * 0.11, 'sine', 0.3 + (1 - near));
  }
  private gnatOsc: OscillatorNode | null = null; private gnatG: GainNode | null = null;
  /** High, wavering whine of a nearby gnat swarm (0..1). */
  gnats(level: number) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (!this.gnatOsc) {
      const ctx = this.ctx;
      this.gnatOsc = ctx.createOscillator(); this.gnatOsc.type = 'sawtooth'; this.gnatOsc.frequency.value = 620;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 7.3; const lg = ctx.createGain(); lg.gain.value = 40; lfo.connect(lg).connect(this.gnatOsc.frequency);
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 2;
      this.gnatG = ctx.createGain(); this.gnatG.gain.value = 0;
      this.gnatOsc.connect(f).connect(this.gnatG).connect(this.master); this.gnatOsc.start(); lfo.start();
    }
    this.ramp(this.gnatG!.gain, level * level * 0.035, 0.3);
  }

  // ------------------------------------------------------------ per frame
  update(dt: number, s: AudioState) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.t += dt;
    const gust = 0.55 + 0.45 * Math.sin(this.t * 0.37) * Math.sin(this.t * 0.13 + 1.3) + 0.15 * Math.sin(this.t * 2.1);
    const w = Math.max(0, s.wind) * gust;
    const air = s.mode === 'fly' ? Math.min(1, s.flySpeed / 120) : 0;
    this.ramp(this.windG.gain, 0.06 + w * 0.16 + air * 0.25, 0.3);
    this.ramp(this.windF.frequency, 300 + w * 500 + air * 900, 0.3);
    this.ramp(this.rustleG.gain, (0.012 + w * 0.05) * (s.mode === 'fly' ? 0.5 : 1), 0.15);
    // wings
    const flapping = s.mode === 'fly' && s.thrusting && !s.dead;
    this.ramp(this.wingG.gain, flapping ? 0.14 : 0, flapping ? 0.04 : 0.12);
    const wf = 80 + Math.min(40, s.flySpeed * 0.2);
    this.ramp(this.wingOsc.frequency, wf, 0.1); this.ramp(this.wingOsc2.frequency, wf * 2.007, 0.1);
    this.ramp(this.glideG.gain, s.mode === 'fly' && !s.thrusting ? 0.05 + air * 0.08 : 0, 0.2);
    // footsteps: ladybirds take ~10 tiny steps a second at walking pace
    if ((s.mode === 'ground' || s.mode === 'climb') && s.speed > 0.5 && !s.dead) {
      this.stepPhase += dt * (6 + s.speed * 0.9);
      if (this.stepPhase >= 1) { this.stepPhase -= 1; this.step(s.onWater, s.mode === 'climb'); }
    }
    // birds by day, crickets by night
    this.nextBird -= dt;
    if (this.nextBird <= 0) { if (Math.random() < s.day) this.bird(); this.nextBird = rand(0.6, 3.5); }
    const night = 1 - s.day;
    if (night > 0.05) for (const c of this.crickets) { c.next -= dt; if (c.next <= 0) { this.chirp(c, 0.03 * night); c.next = c.rate * rand(0.9, 1.1); } }
    // danger: heartbeat quickens and a low string cluster swells as a spider closes in
    const dz = s.dead ? 0 : s.danger;
    this.ramp(this.dreadG.gain, dz * dz * 0.08 + (s.charging ? 0.06 : 0), 0.4);
    if (dz > 0.15) {
      this.nextBeat -= dt;
      if (this.nextBeat <= 0) {
        const v = 0.12 + dz * 0.3;
        this.tone(62, 40, 0.12, v, 0, 0, 'sine', 0); this.tone(58, 38, 0.1, v * 0.7, 0, 0.16, 'sine', 0);
        this.nextBeat = 1.1 - dz * 0.65;
      }
    }
  }
  setMuted(m: boolean) { this.muted = m; if (this.ctx) this.ramp(this.master.gain, m ? 0 : this.volume, 0.05); }
}
