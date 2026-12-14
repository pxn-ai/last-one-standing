/**
 * Fully synthesized spatial audio (no sample files). Every world sound goes through an HRTF
 * PannerNode and is delayed by its distance / speed of sound; a shared convolver adds
 * environment reverb (outdoor slap, bigger for explosions), and weather muffles distant sounds.
 */
const SPEED_OF_SOUND = 343;

type Build = (ctx: AudioContext, out: AudioNode, t: number, dist: number) => number; // returns duration

interface EngineVoice { osc1: OscillatorNode; osc2: OscillatorNode; gain: GainNode; filter: BiquadFilterNode; panner: PannerNode; seen: boolean; heli: boolean }

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private world!: GainNode;
  private worldFilter!: BiquadFilterNode;
  private reverb!: ConvolverNode;
  private reverbSend!: GainNode;
  private ui!: GainNode;
  private noise!: AudioBuffer;
  private rain: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private wind: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private stormHum: { osc: OscillatorNode; gain: GainNode } | null = null;
  private engines = new Map<number, EngineVoice>();
  private listener = { x: 0, y: 0, z: 0 };
  volume = 0.7;

  /** Must be called from a user gesture (browser autoplay policy). */
  unlock(): void {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 6;
    this.master.connect(comp).connect(ctx.destination);
    this.worldFilter = ctx.createBiquadFilter();
    this.worldFilter.type = 'lowpass'; this.worldFilter.frequency.value = 18000;
    this.world = ctx.createGain();
    this.world.connect(this.worldFilter).connect(this.master);
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.impulse(2.6, 2.2);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.35;
    this.reverbSend.connect(this.reverb).connect(this.worldFilter);
    this.ui = ctx.createGain();
    this.ui.gain.value = 0.6;
    this.ui.connect(this.master);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  setVolume(v: number): void { this.volume = v; if (this.ctx) this.master.gain.value = v; }

  private impulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = b.getChannelData(c);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay) * (i < ctx.sampleRate * 0.012 ? 0 : 1);
    }
    return b;
  }

  setListener(x: number, y: number, z: number, fx: number, fy: number, fz: number): void {
    this.listener = { x, y, z };
    const ctx = this.ctx;
    if (!ctx) return;
    const l = ctx.listener;
    const t = ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(x, t, 0.02); l.positionY.setTargetAtTime(y, t, 0.02); l.positionZ.setTargetAtTime(z, t, 0.02);
      l.forwardX.setTargetAtTime(fx, t, 0.02); l.forwardY.setTargetAtTime(fy, t, 0.02); l.forwardZ.setTargetAtTime(fz, t, 0.02);
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      (l as unknown as { setPosition(a: number, b: number, c: number): void }).setPosition(x, y, z);
      (l as unknown as { setOrientation(a: number, b: number, c: number, d: number, e: number, f: number): void }).setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  /** Weather muffles the world and adds rain / wind beds. */
  setWeather(rain: number, wind: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.worldFilter.frequency.setTargetAtTime(18000 - rain * 12500, t, 0.5);
    if (!this.rain) {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 900;
      const f2 = ctx.createBiquadFilter(); f2.type = 'lowpass'; f2.frequency.value = 7000;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(f).connect(f2).connect(gain).connect(this.master); src.start();
      this.rain = { src, gain };
    }
    if (!this.wind) {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true; src.playbackRate.value = 0.5;
      const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = 400; filter.Q.value = 0.8;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.master); src.start();
      this.wind = { src, gain, filter };
    }
    this.rain.gain.gain.setTargetAtTime(rain * 0.22, t, 0.8);
    this.wind.gain.gain.setTargetAtTime(0.02 + wind * 0.12, t, 0.8);
    this.wind.filter.frequency.setTargetAtTime(300 + wind * 500 + Math.sin(t * 0.7) * 120, t, 0.4);
  }

  /** Low hum that swells when the listener is close to the storm wall. */
  setStormHum(distToWall: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!this.stormHum) {
      const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 48;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 180;
      const gain = ctx.createGain(); gain.gain.value = 0;
      osc.connect(lp).connect(gain).connect(this.master); osc.start();
      this.stormHum = { osc, gain };
    }
    const v = distToWall < 0 ? 0.22 : Math.max(0, 1 - distToWall / 60) * 0.14;
    this.stormHum.gain.gain.setTargetAtTime(v, ctx.currentTime, 0.3);
  }

  /** Glider / free-fall wind rush, independent of weather. */
  private rush: { gain: GainNode } | null = null;
  setRush(v: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!this.rush) {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 0.5;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(f).connect(gain).connect(this.master); src.start();
      this.rush = { gain };
    }
    this.rush.gain.gain.setTargetAtTime(v * 0.18, ctx.currentTime, 0.2);
  }

  // ------------------------------------------------------------------ positional one-shots
  private play(x: number, y: number, z: number, maxDist: number, build: Build, reverb = 0.25): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const dist = Math.hypot(x - this.listener.x, y - this.listener.y, z - this.listener.z);
    if (dist > maxDist) return;
    const t = ctx.currentTime + dist / SPEED_OF_SOUND;
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 4;
    p.rolloffFactor = 1.1;
    p.maxDistance = maxDist;
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else (p as unknown as { setPosition(a: number, b: number, c: number): void }).setPosition(x, y, z);
    // distant sounds lose their highs
    const air = ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = Math.max(700, 16000 - dist * 22);
    const g = ctx.createGain();
    g.connect(air).connect(p).connect(this.world);
    if (reverb > 0) { const s = ctx.createGain(); s.gain.value = reverb * Math.min(1, 0.3 + dist / 150); p.connect(s).connect(this.reverbSend); }
    const dur = build(ctx, g, t, dist);
    setTimeout(() => { try { p.disconnect(); } catch { /* already gone */ } }, (t - ctx.currentTime + dur + 3) * 1000);
  }

  private noiseBurst(ctx: AudioContext, out: AudioNode, t: number, dur: number, vol: number, type: BiquadFilterType, freq: number, q = 1, sweepTo?: number): void {
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  private tone(ctx: AudioContext, out: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, dur: number, vol: number): void {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** Gunshot by weapon class; loudness (m) sets audible range, suppressed guns are a dull thud. */
  gunshot(cls: string, x: number, y: number, z: number, loudness: number, suppressed: boolean, own: boolean): void {
    const range = (suppressed ? loudness * 0.35 : loudness) * 6;
    const heavy = cls === 'sniper' || cls === 'shotgun' || cls === 'launcher' ? 1.4 : cls === 'pistol' || cls === 'smg' ? 0.8 : 1;
    this.play(x, y, z, range, (ctx, out, t, dist) => {
      const vol = (own ? 0.55 : 0.9) * heavy;
      if (suppressed) {
        this.noiseBurst(ctx, out, t, 0.09, vol * 0.5, 'bandpass', 1200, 1.2);
        this.tone(ctx, out, t, 'sine', 180, 60, 0.08, vol * 0.3);
        return 0.2;
      }
      this.noiseBurst(ctx, out, t, 0.06 + 0.05 * heavy, vol, 'highpass', 900);
      this.noiseBurst(ctx, out, t, 0.25 * heavy, vol * 0.8, 'lowpass', 2400, 0.7, 300);
      this.tone(ctx, out, t, 'sine', 140 / heavy, 38, 0.22 * heavy, vol * 0.9);
      // far-away gunfire turns into a rolling boom
      if (dist > 120) this.noiseBurst(ctx, out, t + 0.05, 0.8, vol * 0.35, 'lowpass', 500, 0.5, 120);
      return 1;
    }, 0.45);
  }

  /**
   * Supersonic crack: when a bullet passes close to the listener it is heard *before* the
   * muzzle report (which still travels at the speed of sound from the shooter).
   */
  bulletPass(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, speed: number): void {
    const ctx = this.ctx;
    if (!ctx || speed < 360) return;
    const lx = this.listener.x - ox, ly = this.listener.y - oy, lz = this.listener.z - oz;
    const along = lx * dx + ly * dy + lz * dz;
    if (along < 8 || along > 900) return;
    const px = lx - dx * along, py = ly - dy * along, pz = lz - dz * along;
    const miss = Math.hypot(px, py, pz);
    if (miss > 7) return;
    const t = ctx.currentTime + along / speed;
    const x = ox + dx * along, y = oy + dy * along, z = oz + dz * along;
    const p = ctx.createPanner();
    p.panningModel = 'HRTF'; p.refDistance = 2;
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; }
    p.connect(this.world);
    const vol = 0.5 * (1 - miss / 8);
    this.noiseBurst(ctx, p, t, 0.03, vol, 'highpass', 3000);
    this.tone(ctx, p, t, 'square', 2400, 900, 0.02, vol * 0.3);
  }

  footstep(material: string, x: number, y: number, z: number, crouch: boolean, stealth: number, own: boolean): void {
    const quiet = (crouch ? 0.35 : 1) * (1 - (stealth - 1) * 0.12) * (own ? 0.5 : 1);
    this.play(x, y, z, 40 * quiet + 6, (ctx, out, t) => {
      const v = 0.35 * quiet;
      switch (material) {
        case 'grass': case 'leaves': case 'dirt': case 'mud': this.noiseBurst(ctx, out, t, 0.09, v, 'lowpass', 900); break;
        case 'sand': case 'snow': case 'gravel': this.noiseBurst(ctx, out, t, 0.12, v, 'bandpass', 2600, 0.6); this.noiseBurst(ctx, out, t + 0.03, 0.06, v * 0.6, 'highpass', 4000); break;
        case 'wood': this.tone(ctx, out, t, 'triangle', 190, 90, 0.08, v); this.noiseBurst(ctx, out, t, 0.04, v * 0.5, 'lowpass', 1500); break;
        case 'metal': this.tone(ctx, out, t, 'square', 640, 610, 0.12, v * 0.25); this.noiseBurst(ctx, out, t, 0.05, v * 0.6, 'highpass', 2500); break;
        case 'water': this.noiseBurst(ctx, out, t, 0.18, v, 'bandpass', 1100, 0.5, 400); break;
        case 'glass': case 'ice': this.noiseBurst(ctx, out, t, 0.05, v, 'highpass', 5000); break;
        default: this.noiseBurst(ctx, out, t, 0.05, v, 'bandpass', 1800, 1.5); this.tone(ctx, out, t, 'sine', 120, 60, 0.05, v * 0.5); break;
      }
      return 0.3;
    }, 0.05);
  }

  explosion(x: number, y: number, z: number, r: number): void {
    this.play(x, y, z, 1600, (ctx, out, t) => {
      const v = Math.min(1.6, 0.6 + r * 0.12);
      this.noiseBurst(ctx, out, t, 1.8, v, 'lowpass', 3000, 0.6, 140);
      this.noiseBurst(ctx, out, t, 0.25, v * 0.8, 'highpass', 1500);
      this.tone(ctx, out, t, 'sine', 90, 24, 1.4, v);
      return 2;
    }, 0.9);
  }

  thunder(dist: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + dist / SPEED_OF_SOUND;
    const v = Math.max(0.15, 0.9 - dist / 2500);
    this.noiseBurst(ctx, this.master, t, 3.5, v, 'lowpass', 400, 0.5, 60);
    this.noiseBurst(ctx, this.master, t + 0.2, 1.2, v * 0.6, 'lowpass', 1200, 0.5, 200);
  }

  /** Generic positional effect by name. */
  fx(kind: string, x: number, y: number, z: number): void {
    const R: Record<string, [number, Build]> = {
      impact: [60, (c, o, t) => { this.noiseBurst(c, o, t, 0.06, 0.25, 'bandpass', 2200, 1.2); return 0.2; }],
      ricochet: [80, (c, o, t) => { this.tone(c, o, t, 'sine', 3200 + Math.random() * 1500, 1400, 0.25, 0.15); this.noiseBurst(c, o, t, 0.04, 0.2, 'highpass', 3000); return 0.4; }],
      metal: [70, (c, o, t) => { this.tone(c, o, t, 'square', 1800, 1700, 0.08, 0.08); this.noiseBurst(c, o, t, 0.05, 0.3, 'highpass', 3000); return 0.2; }],
      glass: [70, (c, o, t) => { for (let i = 0; i < 5; i++) this.tone(c, o, t + i * 0.02, 'sine', 3000 + Math.random() * 3000, 2500, 0.15, 0.08); this.noiseBurst(c, o, t, 0.2, 0.3, 'highpass', 4000); return 0.4; }],
      break: [80, (c, o, t) => { this.noiseBurst(c, o, t, 0.25, 0.4, 'lowpass', 1200, 0.7, 200); this.tone(c, o, t, 'triangle', 150, 50, 0.2, 0.3); return 0.4; }],
      splash: [60, (c, o, t) => { this.noiseBurst(c, o, t, 0.4, 0.4, 'bandpass', 1000, 0.6, 300); return 0.5; }],
      land: [40, (c, o, t) => { this.noiseBurst(c, o, t, 0.15, 0.4, 'lowpass', 600); return 0.2; }],
      jump: [25, (c, o, t) => { this.noiseBurst(c, o, t, 0.07, 0.15, 'lowpass', 800); return 0.1; }],
      reload: [30, (c, o, t) => { this.tone(c, o, t, 'square', 900, 800, 0.03, 0.08); this.tone(c, o, t + 0.35, 'square', 700, 650, 0.04, 0.1); this.noiseBurst(c, o, t + 0.36, 0.05, 0.15, 'highpass', 2500); return 0.5; }],
      melee: [25, (c, o, t) => { this.noiseBurst(c, o, t, 0.18, 0.3, 'bandpass', 1600, 0.8, 500); return 0.3; }],
      throw: [25, (c, o, t) => { this.noiseBurst(c, o, t, 0.2, 0.15, 'bandpass', 900, 0.6, 2000); return 0.3; }],
      bounce: [30, (c, o, t) => { this.tone(c, o, t, 'triangle', 500, 300, 0.05, 0.15); return 0.1; }],
      smokepop: [60, (c, o, t) => { this.noiseBurst(c, o, t, 1.6, 0.25, 'bandpass', 2500, 0.4, 900); return 1.8; }],
      flashbang: [300, (c, o, t) => { this.noiseBurst(c, o, t, 0.4, 1.2, 'highpass', 600); this.tone(c, o, t, 'sine', 70, 30, 0.6, 0.8); return 0.8; }],
      molotov: [80, (c, o, t) => { for (let i = 0; i < 4; i++) this.tone(c, o, t + i * 0.015, 'sine', 2600 + Math.random() * 2000, 1800, 0.12, 0.08); this.noiseBurst(c, o, t, 1.0, 0.35, 'lowpass', 1500, 0.5, 300); return 1.2; }],
      heal: [20, (c, o, t) => { this.noiseBurst(c, o, t, 0.3, 0.12, 'bandpass', 3000, 0.5); return 0.4; }],
      repair: [40, (c, o, t) => { for (let i = 0; i < 3; i++) this.tone(c, o, t + i * 0.12, 'square', 1200, 1100, 0.04, 0.1); return 0.5; }],
      build: [50, (c, o, t) => { for (let i = 0; i < 3; i++) this.tone(c, o, t + i * 0.1, 'triangle', 220, 120, 0.08, 0.3); return 0.5; }],
      enter: [30, (c, o, t) => { this.tone(c, o, t, 'triangle', 300, 200, 0.06, 0.25); this.noiseBurst(c, o, t + 0.05, 0.08, 0.2, 'lowpass', 900); return 0.2; }],
      crash: [120, (c, o, t) => { this.noiseBurst(c, o, t, 0.5, 0.8, 'lowpass', 2500, 0.6, 200); this.tone(c, o, t, 'square', 300, 80, 0.3, 0.2); return 0.6; }],
      tyre: [80, (c, o, t) => { this.noiseBurst(c, o, t, 0.9, 0.4, 'highpass', 1800, 0.7, 6000); return 1; }],
      pickup: [20, (c, o, t) => { this.noiseBurst(c, o, t, 0.08, 0.15, 'bandpass', 1800); return 0.1; }],
      airdrop: [2000, (c, o, t) => { this.tone(c, o, t, 'sawtooth', 70, 60, 4, 0.25); return 4; }],
      fire: [40, (c, o, t) => { this.noiseBurst(c, o, t, 0.7, 0.15, 'lowpass', 900, 0.4); return 0.8; }],
      hurt: [10, (c, o, t) => { this.tone(c, o, t, 'sine', 160, 90, 0.12, 0.3); return 0.2; }],
    };
    const r = R[kind];
    if (r) this.play(x, y, z, r[0], r[1], kind === 'crash' ? 0.4 : 0.1);
  }

  // ------------------------------------------------------------------ engines
  /** Called each frame with every visible vehicle; voices for vehicles not listed fade out. */
  engine(id: number, heli: boolean, x: number, y: number, z: number, rpm: number, running: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    let v = this.engines.get(id);
    if (!v) {
      const osc1 = ctx.createOscillator(); osc1.type = heli ? 'square' : 'sawtooth';
      const osc2 = ctx.createOscillator(); osc2.type = 'square';
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 3;
      const gain = ctx.createGain(); gain.gain.value = 0;
      const panner = ctx.createPanner(); panner.panningModel = 'HRTF'; panner.refDistance = 6; panner.rolloffFactor = 1.2; panner.distanceModel = 'inverse';
      const g2 = ctx.createGain(); g2.gain.value = 0.4;
      osc1.connect(filter); osc2.connect(g2).connect(filter);
      filter.connect(gain).connect(panner).connect(this.world);
      osc1.start(); osc2.start();
      v = { osc1, osc2, gain, filter, panner, seen: true, heli };
      this.engines.set(id, v);
    }
    v.seen = true;
    const t = ctx.currentTime;
    const p = v.panner;
    if (p.positionX) { p.positionX.setTargetAtTime(x, t, 0.05); p.positionY.setTargetAtTime(y, t, 0.05); p.positionZ.setTargetAtTime(z, t, 0.05); }
    const base = heli ? 18 + rpm * 6 : 38 + rpm * 120;
    v.osc1.frequency.setTargetAtTime(base, t, 0.08);
    v.osc2.frequency.setTargetAtTime(base * (heli ? 2.02 : 0.5), t, 0.08);
    v.filter.frequency.setTargetAtTime(heli ? 500 : 300 + rpm * 1600, t, 0.08);
    v.gain.gain.setTargetAtTime(running ? (heli ? 0.5 : 0.16 + rpm * 0.22) : 0, t, 0.15);
  }
  endEngineFrame(): void {
    for (const [id, v] of this.engines) {
      if (!v.seen) {
        v.gain.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.1);
        setTimeout(() => { try { v.osc1.stop(); v.osc2.stop(); v.panner.disconnect(); } catch { /* stopped */ } }, 600);
        this.engines.delete(id);
      } else v.seen = false;
    }
  }

  // ------------------------------------------------------------------ UI
  uiSound(kind: 'click' | 'hit' | 'head' | 'kill' | 'level' | 'dry' | 'pickup' | 'error' | 'count' | 'go' | 'win' | 'lose' | 'armorbreak'): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime, o = this.ui;
    switch (kind) {
      case 'click': this.tone(ctx, o, t, 'square', 900, 700, 0.03, 0.08); break;
      case 'hit': this.tone(ctx, o, t, 'square', 1500, 1300, 0.04, 0.1); break;
      case 'head': this.tone(ctx, o, t, 'square', 2200, 2000, 0.05, 0.12); this.tone(ctx, o, t + 0.05, 'sine', 2600, 2600, 0.08, 0.1); break;
      case 'kill': this.tone(ctx, o, t, 'triangle', 880, 880, 0.12, 0.25); this.tone(ctx, o, t + 0.1, 'triangle', 1320, 1320, 0.2, 0.25); break;
      case 'level': [523, 659, 784, 1046].forEach((f, i) => this.tone(ctx, o, t + i * 0.08, 'triangle', f, f, 0.18, 0.2)); break;
      case 'dry': this.tone(ctx, o, t, 'square', 2000, 1800, 0.02, 0.1); break;
      case 'pickup': this.tone(ctx, o, t, 'triangle', 600, 900, 0.08, 0.15); break;
      case 'error': this.tone(ctx, o, t, 'square', 200, 180, 0.15, 0.1); break;
      case 'count': this.tone(ctx, o, t, 'sine', 660, 660, 0.15, 0.25); break;
      case 'go': this.tone(ctx, o, t, 'sine', 990, 990, 0.4, 0.3); break;
      case 'win': [392, 523, 659, 784, 1046].forEach((f, i) => this.tone(ctx, o, t + i * 0.12, 'triangle', f, f, 0.4, 0.25)); break;
      case 'lose': [392, 330, 262].forEach((f, i) => this.tone(ctx, o, t + i * 0.18, 'triangle', f, f, 0.4, 0.2)); break;
      case 'armorbreak': this.noiseBurst(ctx, o, t, 0.2, 0.4, 'highpass', 3000); this.tone(ctx, o, t, 'square', 500, 200, 0.2, 0.1); break;
    }
  }

  stopAll(): void {
    for (const id of [...this.engines.keys()]) { const v = this.engines.get(id)!; v.seen = false; }
    this.endEngineFrame();
    if (this.ctx) { this.rain?.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2); this.wind?.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2); this.stormHum?.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2); this.rush?.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2); }
  }
}
