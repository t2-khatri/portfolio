// Every sound in the valley is made here with the Web Audio API, so there are no audio files to load or license.
type Hit = "ground" | "wall" | "wood" | "ball";

const NOTES = [293.66, 329.63, 369.99, 440, 493.88, 587.33, 659.26, 739.99]; // D major pentatonic
export type Track = "flute" | "drive" | "calm" | "night" | "none";
export type Choice = Track | "auto";
export const tracks: { id: Track; name: string; what: string }[] = [
  { id: "flute", name: "Valley flute", what: "Flute, plucked strings and a hand drum" },
  { id: "drive", name: "Sunset drive", what: "Faster, with synths and a beat" },
  { id: "calm", name: "Quiet evening", what: "Slow, soft chords" },
  { id: "night", name: "Night sky", what: "Slow bells and crickets" },
  { id: "none", name: "No music", what: "Only the robot, birds and water" },
];
export type Settings = { on: boolean; track: Choice; music: number; effects: number };
export const defaults: Settings = { on: true, track: "auto", music: 70, effects: 70 };
const TEMPO: Record<Track, number> = { flute: 0.46, drive: 0.15, calm: 0.62, night: 0.8, none: 0.5 };

// Music for the time of day, by the visitor's own clock.
export function trackForNow(hour = new Date().getHours()): Track {
  if (hour >= 5 && hour < 12) return "flute"; // morning
  if (hour >= 12 && hour < 17) return "drive"; // afternoon
  if (hour >= 17 && hour < 21) return "calm"; // evening
  return "night";
}

export class Sound {
  private ctx = new AudioContext();
  private out = this.ctx.createGain();
  private music = this.ctx.createGain();
  private fx = this.ctx.createGain();
  private echo = this.ctx.createDelay(1);
  private musicEcho = this.ctx.createGain();
  private fxEcho = this.ctx.createGain();
  private noise: AudioBuffer;
  private motor: { a: OscillatorNode; b: OscillatorNode; filter: BiquadFilterNode; gain: GainNode };
  private roll: GainNode;
  private water: GainNode;
  private timer = 0;
  private beat = 0;
  private nextBeat = 0;
  private step = 3;
  private lastHit = 0;
  private quiet = false;
  private set: Settings;
  private playing: Track = "none";

  constructor(settings: Settings) {
    const c = this.ctx;
    this.set = settings;
    this.out.gain.value = 0;
    const limit = c.createDynamicsCompressor();
    limit.threshold.value = -12; limit.ratio.value = 8;
    this.out.connect(limit).connect(c.destination);
    this.music.connect(this.out);
    this.fx.connect(this.out);
    // Soft echo, as if the hills answer back
    const back = c.createGain(), soft = c.createBiquadFilter();
    this.echo.delayTime.value = 0.345; back.gain.value = 0.36; soft.type = "lowpass"; soft.frequency.value = 1700;
    this.echo.connect(soft).connect(back).connect(this.echo);
    soft.connect(this.out);
    this.musicEcho.connect(this.echo);
    this.fxEcho.connect(this.echo);

    this.noise = c.createBuffer(1, c.sampleRate * 3, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Robot motor: two soft oscillators, silent when it stands still
    const a = c.createOscillator(), b = c.createOscillator(), filter = c.createBiquadFilter(), gain = c.createGain();
    a.type = "triangle"; b.type = "sawtooth"; filter.type = "lowpass"; filter.frequency.value = 300; gain.gain.value = 0;
    const thin = c.createGain(); thin.gain.value = 0.3;
    a.connect(filter); b.connect(thin).connect(filter); filter.connect(gain).connect(this.fx);
    a.start(); b.start();
    this.motor = { a, b, filter, gain };
    this.roll = this.bed("bandpass", 520, 0.7);
    this.water = this.bed("bandpass", 950, 0.9);
    this.bed("lowpass", 340, 0.4).gain.value = 0.05; // wind
    this.nextBeat = c.currentTime + 0.8;
    this.timer = window.setInterval(() => this.plan(), 120);
    document.addEventListener("visibilitychange", this.visible);
    void c.resume();
    this.level();
  }

  change(next: Settings) {
    this.set = next;
    this.level();
  }
  /** Turn down while someone is reading or watching a video. */
  hush(on: boolean) { this.quiet = on; this.level(); }
  dispose() {
    clearInterval(this.timer);
    document.removeEventListener("visibilitychange", this.visible);
    void this.ctx.close();
  }

  /** Called every frame. */
  drive(speed: number, inAir: boolean, pondDistance: number) {
    const t = this.ctx.currentTime, s = Math.min(1.5, speed / 11), m = this.motor;
    m.a.frequency.setTargetAtTime(62 + s * 88, t, 0.07);
    m.b.frequency.setTargetAtTime(124.6 + s * 177, t, 0.07);
    m.filter.frequency.setTargetAtTime(240 + s * 620, t, 0.08);
    m.gain.gain.setTargetAtTime(s < 0.04 ? 0 : 0.045 + s * 0.05, t, 0.1);
    this.roll.gain.setTargetAtTime(inAir ? 0 : s * 0.035, t, 0.08);
    this.water.gain.setTargetAtTime(0.13 * Math.max(0, 1 - pondDistance / 20) ** 1.5, t, 0.25);
  }
  hit(kind: Hit, force: number) {
    const t = this.ctx.currentTime;
    if (force < 1.2 || t - this.lastHit < 0.05) return;
    this.lastHit = t;
    const v = Math.min(1, force / 12);
    const [f, end, len] = { ground: [120, 48, 0.16], wall: [170, 70, 0.14], wood: [330, 190, 0.09], ball: [230, 95, 0.17] }[kind];
    this.tone("sine", f, end, 0.32 * v + 0.05, len);
    this.hiss(kind === "wood" ? 1900 : 700, 0.16 * v, 0.06);
  }
  hop() { this.tone("triangle", 210, 520, 0.16, 0.2); }
  arrive() { [2, 4, 5].forEach((n, i) => this.pluck(NOTES[n] * 2, this.ctx.currentTime + i * 0.085, 0.09)); }
  travel() { this.hiss(1400, 0.14, 0.4); this.tone("sine", 300, 900, 0.1, 0.35); }
  chest() { [0, 1, 2, 3, 5, 7].forEach((n, i) => this.pluck(NOTES[n] * 2, this.ctx.currentTime + 0.1 + i * 0.07, 0.08)); }
  goal() {
    [0, 2, 3, 5, 3, 5].forEach((n, i) => this.pluck(NOTES[n] * 2, this.ctx.currentTime + i * 0.1, 0.15));
    this.hiss(1100, 0.2, 1.5); // the crowd
  }

  // ---------- inside ----------
  private visible = () => void (document.hidden ? this.ctx.suspend() : this.ctx.resume());
  private level() {
    const t = this.ctx.currentTime, { on, music, effects } = this.set, m = (music / 70) ** 1.6, f = (effects / 70) ** 1.6;
    this.out.gain.setTargetAtTime(!on ? 0 : this.quiet ? 0.18 : 0.85, t, 0.12);
    this.music.gain.setTargetAtTime(m * 0.5, t, 0.08);
    this.musicEcho.gain.setTargetAtTime(m, t, 0.08);
    this.fx.gain.setTargetAtTime(f, t, 0.08);
    this.fxEcho.gain.setTargetAtTime(f, t, 0.08);
  }
  private bed(type: BiquadFilterType, freq: number, q: number) {
    const s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    s.buffer = this.noise; s.loop = true; f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = 0;
    s.connect(f).connect(g).connect(this.fx);
    s.start(0, Math.random() * 2);
    return g;
  }
  private envelope(peak: number, at: number, attack: number, len: number, to: AudioNode) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    g.connect(to);
    return g;
  }
  private tone(type: OscillatorType, from: number, to: number, vol: number, len: number, at = this.ctx.currentTime, dest: AudioNode = this.fx) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(to, at + len);
    o.connect(this.envelope(vol, at, 0.006, len, dest));
    o.start(at); o.stop(at + len + 0.05);
  }
  private hiss(freq: number, vol: number, len: number) {
    const t = this.ctx.currentTime, s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter();
    s.buffer = this.noise; f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 0.8;
    s.connect(f).connect(this.envelope(vol, t, len * 0.15, len, this.fx));
    s.start(t, Math.random()); s.stop(t + len + 0.05);
  }
  private pluck(freq: number, at: number, vol: number, dest: AudioNode = this.fx) {
    const e = this.envelope(vol, at, 0.005, 1.1, dest);
    e.connect(dest === this.music ? this.musicEcho : this.fxEcho);
    for (const [k, v] of [[1, 1], [2, 0.32], [3.01, 0.12]]) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.frequency.value = freq * k; g.gain.value = v;
      o.connect(g).connect(e); o.start(at); o.stop(at + 1.2);
    }
  }
  private flute(freq: number, at: number, len: number) {
    const c = this.ctx, o = c.createOscillator(), vib = c.createOscillator(), depth = c.createGain(), g = c.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(freq * 0.975, at);
    o.frequency.linearRampToValueAtTime(freq, at + 0.07);
    vib.frequency.value = 5.1; depth.gain.setValueAtTime(0, at); depth.gain.linearRampToValueAtTime(freq * 0.007, at + Math.min(len, 0.6));
    vib.connect(depth).connect(o.frequency);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.15, at + 0.09);
    g.gain.setValueAtTime(0.15, at + Math.max(0.1, len - 0.12));
    g.gain.linearRampToValueAtTime(0, at + len);
    o.connect(g); g.connect(this.music); g.connect(this.musicEcho);
    for (const x of [o, vib]) { x.start(at); x.stop(at + len + 0.05); }
  }
  private bird(at: number) {
    const f = 2300 + Math.random() * 1300, n = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) this.tone("sine", f * (1 + Math.random() * 0.15), f * 0.8, 0.022, 0.1, at + i * 0.14, this.fx);
  }
  private pad(freq: number, at: number, len: number) {
    const c = this.ctx, f = c.createBiquadFilter(), g = c.createGain();
    f.type = "lowpass"; f.frequency.setValueAtTime(420, at); f.frequency.linearRampToValueAtTime(1100, at + len * 0.5); f.frequency.linearRampToValueAtTime(420, at + len);
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.075, at + len * 0.35); g.gain.linearRampToValueAtTime(0, at + len);
    f.connect(g); g.connect(this.music); g.connect(this.musicEcho);
    for (const d of [0.997, 1.003]) { const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = freq * d; o.connect(f); o.start(at); o.stop(at + len + 0.05); }
  }
  private synth(freq: number, at: number, len: number, vol: number, bright: number) {
    const o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter();
    o.type = "sawtooth"; o.frequency.value = freq;
    f.type = "lowpass"; f.Q.value = 3; f.frequency.setValueAtTime(bright, at); f.frequency.exponentialRampToValueAtTime(180, at + len);
    const e = this.envelope(vol, at, 0.006, len, this.music);
    if (bright > 900) e.connect(this.musicEcho);
    o.connect(f).connect(e); o.start(at); o.stop(at + len + 0.05);
  }
  private tick(at: number, vol: number, len: number, freq: number) {
    const s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter();
    s.buffer = this.noise; f.type = "highpass"; f.frequency.value = freq;
    s.connect(f).connect(this.envelope(vol, at, 0.002, len, this.music));
    s.start(at, Math.random()); s.stop(at + len + 0.05);
  }

  // Every tune makes itself up as it goes, a few notes ahead of time.
  private plan() {
    if (this.ctx.state !== "running") return;
    const now = this.ctx.currentTime, track = this.set.track === "auto" ? trackForNow() : this.set.track, beat = TEMPO[track];
    if (track !== this.playing) { this.playing = track; this.beat = 0; this.step = 3; this.nextBeat = Math.max(this.nextBeat, now + 0.25); }
    if (this.nextBeat < now) this.nextBeat = now + 0.05;
    while (this.nextBeat < now + 0.4) {
      const t = this.nextBeat, b = this.beat++;
      if (track === "flute") this.fluteTune(t, b);
      if (track === "drive") this.driveTune(t, b);
      if (track === "calm") this.calmTune(t, b);
      if (track === "night") this.nightTune(t, b);
      else if (Math.random() < 0.15 * beat) this.bird(t + Math.random() * 0.3);
      this.nextBeat += beat;
    }
  }
  // A flute wandering over a plucked pattern and a small hand drum
  private fluteTune(t: number, b: number) {
    const bar = Math.floor(b / 6), six = b % 6, root = [0, 4, 3, 0][bar % 4];
    const chord = [NOTES[root] / 2, NOTES[(root + 2) % 5], NOTES[(root + 3) % 5]];
    this.pluck(chord[[0, 1, 2, 1, 2, 1][six]], t, six === 0 ? 0.17 : 0.09, this.music);
    if (bar % 8 > 1) {
      if (six === 0 || six === 3) this.tone("sine", six ? 150 : 105, six ? 105 : 62, 0.24, 0.2, t, this.music);
      else if (six === 2 || six === 5) this.tone("sine", 340, 260, 0.07, 0.07, t, this.music);
    }
    // The flute plays for four bars, then rests for two
    if (bar % 6 < 4 && (six === 0 || (six === 3 && Math.random() > 0.25) || (six === 5 && Math.random() > 0.65))) {
      this.step = Math.max(0, Math.min(NOTES.length - 1, this.step + [-2, -1, -1, 1, 1, 2][Math.floor(Math.random() * 6)]));
      const last = bar % 6 === 3 && six >= 3;
      this.flute(NOTES[last ? 5 : this.step], t, TEMPO.flute * (last ? 2.7 : six === 5 ? 0.9 : 1.9));
    }
  }
  private driveTune(t: number, b: number) {
    const bar = Math.floor(b / 16), s = b % 16;
    const [root, third] = [[73.42, 1.189], [58.27, 1.26], [87.31, 1.26], [65.41, 1.26]][bar % 4];
    if (s % 2 === 0) this.synth(root * (s % 8 === 6 ? 2 : 1), t, 0.2, 0.2, 520);
    const up = [1, third, 1.5, 2, 1.5, third, 2, 3 * 0.75][Math.floor(s / 1) % 8];
    if (bar % 8 > 1 && s % 2 === (bar % 2)) this.synth(root * 4 * up, t, 0.24, 0.09, 1500 + 900 * Math.sin(b * 0.03));
    if (s % 4 === 0) this.tone("sine", 140, 45, 0.42, 0.2, t, this.music);
    if (bar > 0 && (s === 4 || s === 12)) this.tick(t, 0.13, 0.13, 1500);
    if (bar > 0 && s % 4 === 2) this.tick(t, 0.05, 0.05, 7000);
    if (s === 0) for (const k of [2, 2 * third, 3]) this.pad(root * k, t, TEMPO.drive * 17);
  }
  private nightTune(t: number, b: number) {
    const bar = Math.floor(b / 8), s = b % 8;
    if (s === 0) for (const f of [[123.47, 185, 293.66], [98, 146.83, 246.94], [110, 164.81, 277.18], [92.5, 138.59, 220]][bar % 4]) this.pad(f, t, TEMPO.night * 9);
    if (s === 0 || (s !== 7 && Math.random() > 0.62)) this.pluck(NOTES[[4, 1, 5, 2][bar % 4]] * (s % 4 ? 2 : 1) * (Math.random() > 0.8 ? 1.5 : 1), t, 0.09, this.music);
    if (Math.random() > 0.55) for (let i = 0; i < 5; i++) this.tone("sine", 4300, 4200, 0.011, 0.035, t + 0.1 + i * 0.055); // crickets
  }
  private calmTune(t: number, b: number) {
    const bar = Math.floor(b / 8), s = b % 8;
    if (s === 0) for (const f of [[146.83, 220, 369.99], [123.47, 185, 293.66], [98, 196, 293.66], [110, 220, 329.63]][bar % 4]) this.pad(f, t, TEMPO.calm * 9.5);
    if (s % 2 === 1 && Math.random() > 0.45) this.pluck(NOTES[Math.floor(Math.random() * 6)] * (Math.random() > 0.7 ? 2 : 1), t, 0.1, this.music);
  }
}
