// The sound of a struck sphere.
//
// A bump on a sphere is a sum of zonal harmonics, and the one of degree l swings at
// the rate sqrt(l(l+1)). Those rates are not whole multiples of one another, which is
// why a struck shell sounds like a bell or a gong and not like a string. Each strike
// here is played as one sine tone per degree, at those ratios.

/** Legendre polynomials P_0 … P_top at x. */
function zonal(x, top) {
  const out = new Float32Array(top + 1);
  out[0] = 1;
  if (top > 0) out[1] = x;
  for (let l = 1; l < top; l++) out[l + 1] = ((2 * l + 1) * x * out[l] - l * out[l - 1]) / (l + 1);
  return out;
}

// Two octaves of a five-note scale, in semitones above the lowest note.
const SCALE = [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24];

/**
 * The tones of one strike.
 * @param {Float32Array} shares  how much of each degree the bump holds (index l)
 * @param {{facing: number, north: number}} seen  cosine of the angle between the struck point and the
 *   point nearest the listener, and how far north on the star the strike fell (−1 to 1)
 * @param {{low?: number, life?: number, top?: number}} options  lowest note in Hz, seconds for the lowest tone to fall to 1/e
 * @returns {{frequency: number, level: number, life: number}[]}
 */
export function tones(shares, seen, { low = 98, life = 2.6, top = 14 } = {}) {
  top = Math.min(top, shares.length - 1);
  const step = SCALE[Math.round(((Math.max(-1, Math.min(1, seen.north)) + 1) / 2) * (SCALE.length - 1))];
  const first = low * 2 ** (step / 12);
  // What is heard is the motion of the point nearest the listener: degree l arrives there scaled by P_l(cos γ).
  const heard = zonal(Math.max(-1, Math.min(1, seen.facing)), top);
  const list = [];
  let total = 0;
  for (let l = 1; l <= top; l++) {
    const level = shares[l] * (0.25 + 0.75 * Math.abs(heard[l]));
    total += level;
    list.push({ frequency: first * Math.sqrt((l * (l + 1)) / 2), level, life: life / (1 + (l * l) / 40) });
  }
  for (const tone of list) tone.level /= total || 1;
  return list.filter((tone) => tone.level > 0.004 && tone.frequency < 9000);
}

export class Chime {
  constructor() {
    this.context = null;
    this.on = false;
    this.volume = 0.6;
  }

  static get possible() {
    return typeof AudioContext !== 'undefined' || typeof webkitAudioContext !== 'undefined';
  }

  /** Build the path every strike plays through. Many strikes at once are held under full scale instead of clipping. */
  attach(context) {
    this.context = context;
    this.master = context.createGain();
    this.limit = context.createDynamicsCompressor();
    this.limit.threshold.value = -14;
    this.limit.knee.value = 12;
    this.limit.ratio.value = 8;
    this.limit.attack.value = 0.004;
    this.limit.release.value = 0.3;
    this.master.connect(this.limit).connect(context.destination);
  }

  /** Start the sound. Browsers allow this only from a click or a key press. */
  async wake() {
    if (!this.context) this.attach(new (window.AudioContext || window.webkitAudioContext)());
    if (this.context.state !== 'running') await this.context.resume();
    this.on = true;
  }

  sleep() {
    this.on = false;
  }

  /**
   * Play one strike.
   * @param {Float32Array} shares  see tones()
   * @param {{facing: number, north: number, across: number}} seen
   * @param {number} strength  0 to 1
   */
  ring(shares, seen, strength = 1) {
    if (!this.on || !this.context) return 0;
    // A sleeping context would save every strike up and play them all at once on waking.
    const live = typeof this.context.resume === 'function' && !('startRendering' in this.context);
    if (live && this.context.state !== 'running') return 0;
    const ctx = this.context, now = ctx.currentTime + 0.01;
    const list = tones(shares, seen);
    const out = ctx.createGain();
    out.gain.value = 0.3 * this.volume * Math.max(0, Math.min(1.5, strength));
    let last = out;
    if (ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.max(-1, Math.min(1, 0.8 * (seen.across || 0)));
      out.connect(pan);
      last = pan;
    }
    last.connect(this.master);
    let longest = 0;
    for (const tone of list) {
      const voice = ctx.createOscillator(), level = ctx.createGain();
      voice.type = 'sine';
      voice.frequency.value = tone.frequency;
      level.gain.setValueAtTime(0, now);
      level.gain.linearRampToValueAtTime(tone.level, now + 0.006);
      level.gain.setTargetAtTime(0, now + 0.006, tone.life);
      voice.connect(level).connect(out);
      voice.start(now);
      voice.stop(now + 0.006 + 7 * tone.life);
      longest = Math.max(longest, 7 * tone.life);
    }
    setTimeout(() => { out.disconnect(); last.disconnect(); }, (longest + 0.5) * 1000);
    return list.length;
  }
}
