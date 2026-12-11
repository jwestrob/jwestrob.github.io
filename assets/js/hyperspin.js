// Hyperspin: the wave of two coupled spins, drawn as circles of light on a 3-sphere.
//
// A point of the 3-sphere is a pair of complex numbers (a, b) with |a|² + |b|² = 1,
// written here as the unit quaternion Q = a + b j. Multiplying Q on the left by a
// phase e^{iθ} runs around a great circle: a Hopf fiber. Each fiber sits over one
// point of an ordinary sphere, and the picture draws thousands of them.
//
// A spin state is a wave on this sphere, D^j_{mn}. Two of them multiplied give a sum
// of waves, one for each total spin J, weighted by Clebsch–Gordan coefficients.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Glow } from './glow.js';

const TAU = Math.PI * 2;
const RAD = Math.PI / 180;
const round = Math.round;

// ---- spin algebra ---------------------------------------------------------------

const LNF = new Float64Array(80); // logarithms of factorials
for (let i = 1; i < LNF.length; i++) LNF[i] = LNF[i - 1] + Math.log(i);

/** Wigner's small d-function d^j_{mn}(β); j, m, n may be half-integers. */
export function wignerd(j, m, n, beta) {
  const c = Math.cos(beta / 2), s = Math.sin(beta / 2);
  const jm = round(j + m), jmm = round(j - m), jn = round(j + n), jnm = round(j - n), mn = round(m - n);
  const pre = 0.5 * (LNF[jm] + LNF[jmm] + LNF[jn] + LNF[jnm]);
  let sum = 0;
  for (let k = Math.max(0, -mn); k <= Math.min(jn, jmm); k++) {
    const den = LNF[jn - k] + LNF[k] + LNF[mn + k] + LNF[jmm - k];
    const term = Math.exp(pre - den) * Math.pow(c, round(2 * j) - mn - 2 * k) * Math.pow(s, mn + 2 * k);
    sum += (mn + k) & 1 ? -term : term;
  }
  return sum;
}

/** The Clebsch–Gordan coefficient ⟨j1 m1, j2 m2 | J M⟩. */
export function clebschGordan(j1, m1, j2, m2, J, M) {
  if (Math.abs(m1 + m2 - M) > 1e-9 || J > j1 + j2 + 1e-9 || J < Math.abs(j1 - j2) - 1e-9) return 0;
  if (Math.abs(m1) > j1 + 1e-9 || Math.abs(m2) > j2 + 1e-9 || Math.abs(M) > J + 1e-9) return 0;
  const f = (x) => LNF[round(x)];
  const pre = 0.5 * (Math.log(2 * J + 1) + f(J + j1 - j2) + f(J - j1 + j2) + f(j1 + j2 - J) - f(j1 + j2 + J + 1)
    + f(J + M) + f(J - M) + f(j1 - m1) + f(j1 + m1) + f(j2 - m2) + f(j2 + m2));
  let sum = 0;
  const lo = Math.max(0, round(j2 - J - m1), round(j1 + m2 - J));
  const hi = Math.min(round(j1 + j2 - J), round(j1 - m1), round(j2 + m2));
  for (let k = lo; k <= hi; k++) {
    const den = f(k) + f(j1 + j2 - J - k) + f(j1 - m1 - k) + f(j2 + m2 - k) + f(J - j2 + m1 + k) + f(J - j1 - m2 + k);
    sum += (k & 1 ? -1 : 1) * Math.exp(pre - den);
  }
  return sum;
}

/** The nearest projection a spin j allows: m − j is a whole number and |m| ≤ j. */
export function legal(j, m) {
  return Math.max(-j, Math.min(j, Math.round(m - j) + j));
}

/** The total spins a pair can have once the projection N is fixed. */
export function totals(a, b) {
  const list = [];
  for (let J = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[2] + b[2])); J <= a[0] + b[0] + 1e-9; J++) list.push(J);
  return list;
}

// ---- quaternions as [real, i, j, k] ---------------------------------------------

const qmul = (p, q) => [
  p[0] * q[0] - p[1] * q[1] - p[2] * q[2] - p[3] * q[3],
  p[0] * q[1] + p[1] * q[0] + p[2] * q[3] - p[3] * q[2],
  p[0] * q[2] - p[1] * q[3] + p[2] * q[0] + p[3] * q[1],
  p[0] * q[3] + p[1] * q[2] - p[2] * q[1] + p[3] * q[0],
];
const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
const qunit = (q) => { const L = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return q.map((x) => x / L); };
const versor = (axis, half) => { const s = Math.sin(half); return [Math.cos(half), axis[0] * s, axis[1] * s, axis[2] * s]; };
/** Turn the 3-vector v by the unit quaternion q. */
const qturn = (q, v) => qmul(qmul(q, [0, v[0], v[1], v[2]]), qconj(q)).slice(1);

// ---- the wave, one value per circle ---------------------------------------------

const TABLE = 640; // samples of each d-function between the poles
const R2A = 1 / 1.32471795724474602596; // a sequence whose every prefix covers the sphere evenly
const R2B = R2A * R2A;

class SpinField {
  constructor(count) {
    this.count = count;
    this.beta = new Float32Array(count);
    this.phi = new Float32Array(count);
    this.normal = new Float32Array(count * 3); // the point of the ordinary sphere each circle sits over
    for (let i = 0; i < count; i++) {
      const u = (0.5 + (i + 1) * R2A) % 1, v = (0.5 + (i + 1) * R2B) % 1;
      const beta = Math.acos(1 - 2 * u), phi = TAU * v;
      this.beta[i] = beta;
      this.phi[i] = phi;
      this.normal.set([Math.cos(beta), Math.sin(beta) * Math.sin(phi), Math.sin(beta) * Math.cos(phi)], i * 3);
    }
    this.key = '';
    this.empty = false;
  }

  /** Build the tables for a pair of spins a = [j, m, n], b = [j, m, n]. */
  configure({ a, b, tilt, total }, active) {
    const [j1, m1, n1] = a, [j2, m2, n2] = b;
    const N = n1 + n2;
    const key = [j1, m1, n1, j2, n2, active].join(',');
    if (key !== this.key) {
      this.key = key;
      this.N = N;
      this.active = active;
      this.Js = totals(a, b);
      this.ms = [];
      for (let m = -j2; m <= j2 + 1e-9; m++) this.ms.push(m);
      const nJ = this.Js.length, nm = this.ms.length;
      this.tables = new Array(nJ * nm).fill(null);
      this.basisRe = new Float32Array(nJ * nm * active);
      this.basisIm = new Float32Array(nJ * nm * active);
      const right = this.Js.map((J) => clebschGordan(j1, n1, j2, n2, J, N));
      for (let a1 = 0; a1 < nJ; a1++) {
        const J = this.Js[a1];
        for (let a2 = 0; a2 < nm; a2++) {
          const M = m1 + this.ms[a2];
          const weight = right[a1] * clebschGordan(j1, m1, j2, this.ms[a2], J, M);
          if (Math.abs(M) > J + 1e-9 || Math.abs(weight) < 1e-12) continue;
          const table = new Float32Array(TABLE + 1);
          for (let s = 0; s <= TABLE; s++) table[s] = weight * wignerd(J, M, N, (Math.PI * s) / TABLE);
          this.tables[a1 * nm + a2] = table;
          const offset = (a1 * nm + a2) * active;
          for (let i = 0; i < active; i++) {
            const x = (this.beta[i] / Math.PI) * TABLE, s = Math.min(TABLE - 1, Math.floor(x));
            const d = table[s] + (table[s + 1] - table[s]) * (x - s);
            this.basisRe[offset + i] = d * Math.cos(M * this.phi[i]);
            this.basisIm[offset + i] = d * Math.sin(M * this.phi[i]);
          }
        }
      }
      this.sumRe = new Float32Array(nJ * active);
      this.sumIm = new Float32Array(nJ * active);
    }

    // Tilting the second spin spreads it over its neighbors in m.
    const nJ = this.Js.length, nm = this.ms.length, n = this.active;
    this.M1 = m1;
    this.mix = this.ms.map((m) => wignerd(j2, m2, m, tilt * RAD));
    this.sumRe.fill(0);
    this.sumIm.fill(0);
    for (let a1 = 0; a1 < nJ; a1++) {
      for (let a2 = 0; a2 < nm; a2++) {
        const w = this.mix[a2];
        if (!this.tables[a1 * nm + a2] || Math.abs(w) < 1e-9) continue;
        const from = (a1 * nm + a2) * n, to = a1 * n;
        for (let i = 0; i < n; i++) {
          this.sumRe[to + i] += w * this.basisRe[from + i];
          this.sumIm[to + i] += w * this.basisIm[from + i];
        }
      }
    }
    this.only = this.Js.findIndex((J) => Math.abs(J - total) < 1e-9); // -1 keeps every total spin
    this.scale = 1;
    // One brightness scale for the whole cycle, so the picture dims when the wave spreads out.
    const probe = new Float32Array(n * 2);
    let peak = 0;
    for (const tau of [0, 0.113, 0.271, 0.389, 0.5, 0.737]) {
      this.evaluate(tau, probe);
      for (let i = 0; i < n; i++) peak = Math.max(peak, probe[2 * i] ** 2 + probe[2 * i + 1] ** 2);
      if (this.only >= 0) break;
    }
    this.empty = !(peak > 1e-12);
    this.scale = this.empty ? 0 : 1 / Math.sqrt(peak);
  }

  /** Each total spin J turns its phase at its own rate, J(J+1). */
  phaseOf(a1, tau) {
    if (this.only >= 0) return 0;
    const J = this.Js[a1], J0 = this.Js[0];
    return -Math.PI * tau * (J * (J + 1) - J0 * (J0 + 1));
  }

  /** Write the wave on each circle into out as (real, imaginary) pairs. */
  evaluate(tau, out) {
    const n = this.active;
    out.fill(0, 0, n * 2);
    for (let a1 = 0; a1 < this.Js.length; a1++) {
      if (this.only >= 0 && a1 !== this.only) continue;
      const angle = this.phaseOf(a1, tau);
      const c = Math.cos(angle) * this.scale, s = Math.sin(angle) * this.scale, from = a1 * n;
      for (let i = 0; i < n; i++) {
        const re = this.sumRe[from + i], im = this.sumIm[from + i];
        out[2 * i] += c * re - s * im;
        out[2 * i + 1] += s * re + c * im;
      }
    }
  }

  /** The wave on the circle over one point (β, φ) of the ordinary sphere. */
  at(beta, phi, tau) {
    const nm = this.ms.length;
    let re = 0, im = 0;
    const x = (beta / Math.PI) * TABLE, s = Math.min(TABLE - 1, Math.max(0, Math.floor(x)));
    for (let a1 = 0; a1 < this.Js.length; a1++) {
      if (this.only >= 0 && a1 !== this.only) continue;
      let pr = 0, pi = 0;
      for (let a2 = 0; a2 < nm; a2++) {
        const table = this.tables[a1 * nm + a2];
        if (!table) continue;
        const d = (table[s] + (table[s + 1] - table[s]) * (x - s)) * this.mix[a2];
        const M = this.M1 + this.ms[a2];
        pr += d * Math.cos(M * phi);
        pi += d * Math.sin(M * phi);
      }
      const angle = this.phaseOf(a1, tau), c = Math.cos(angle), sn = Math.sin(angle);
      re += c * pr - sn * pi;
      im += sn * pr + c * pi;
    }
    return [re * this.scale, im * this.scale];
  }
}

// ---- drawing ----------------------------------------------------------------------

const THREAD_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 uTurn;      // the rotation in four dimensions
uniform vec2 uViewport;  // drawing buffer, pixels
uniform float uWidth;    // half-width of a thread, pixels
uniform float uGain;
uniform float uContrast;
uniform float uTwoN;     // color cycles along each circle
uniform float uPhase;
uniform float uFocus;    // distance from the eye that is sharp
uniform float uBlur;     // pixels of blur per unit of defocus
uniform vec2 uFade;      // threads fade out between these radii
uniform float uHaze;
uniform float uEven;     // lifts the large outer circles against the crowded center
uniform float uSwell;    // threads thicken where the projection magnifies
uniform float uSolo;
in float aT;
in float aSide;
in vec2 aBase;           // the circle's point on the ordinary sphere: (β, φ)
in vec2 aField;          // the wave on this circle
in float aRand;
out float vAcross;
out float vPhase;
out float vLight;

void main() {
  float lit = dot(aField, aField);
  // A soft floor keeps faint circles dark, so the lit ropes stand apart.
  float light = uSolo > 0.5 ? 1.0 : pow(lit, uContrast) * smoothstep(0.02, 0.22, lit);
  if (light < 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

  float theta = aT * 6.28318530718;
  float eta = 0.5 * aBase.x;
  float x1 = theta + 0.5 * aBase.y, x2 = theta - 0.5 * aBase.y;
  float ce = cos(eta), se = sin(eta);
  vec4 q = vec4(ce * cos(x1), ce * sin(x1), se * cos(x2), se * sin(x2));
  vec4 dq = vec4(-q.y, q.x, -q.w, q.z);
  q = uTurn * q;
  dq = uTurn * dq;

  // Stereographic projection from the pole q.w = 1, and its derivative along the circle.
  float k = 1.0 / max(1.0 - q.w, 1e-4);
  vec3 X = q.xyz * k;
  vec3 T = (dq.xyz + X * dq.w) * k;

  vec4 mv = modelViewMatrix * vec4(X, 1.0);
  vec4 clip = projectionMatrix * mv;
  vec4 clipT = projectionMatrix * (modelViewMatrix * vec4(T, 0.0));
  vec2 dir = (clipT.xy * clip.w - clip.xy * clipT.w) * uViewport;
  float len = length(dir);
  vec2 normal = len > 1e-12 ? vec2(-dir.y, dir.x) / len : vec2(0.0);

  float depth = -mv.z;
  float blur = uBlur * abs(depth - uFocus) / max(depth, 0.2);
  float core = uWidth * (0.8 + 0.4 * aRand) * pow(min(k, 6.0), uSwell);
  float width = core + blur;
  clip.xy += normal * aSide * width * 2.0 / uViewport * clip.w;
  gl_Position = clip;

  float radius = length(X);
  float fade = (1.0 - smoothstep(uFade.x, uFade.y, radius)) * smoothstep(0.3, 1.4, depth);
  float haze = exp(-uHaze * max(depth - uFocus, 0.0));
  vAcross = aSide;
  vPhase = atan(aField.y, aField.x) + uTwoN * theta + uPhase;
  vLight = uGain * light * fade * haze * (core / width) * (0.7 + 0.6 * aRand) * pow(min(k, 6.0), uEven - uSwell);
}`;

const THREAD_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uWarm;
uniform vec3 uCool;
uniform vec3 uSoloTint;
uniform float uCrest;
uniform float uBalance;
uniform float uSolo;
in float vAcross;
in float vPhase;
in float vLight;
out vec4 outColor;
void main() {
  float edge = 1.0 - vAcross * vAcross;
  float c = cos(vPhase);
  vec3 tint = mix(uCool, uWarm, smoothstep(-0.7, 0.7, c + uBalance));
  float crest = mix(1.0, c * c, uCrest);
  if (uSolo > 0.5) { tint = uSoloTint; crest = 1.0; }
  outColor = vec4(tint * (vLight * edge * edge * crest), 1.0);
}`;

export const DEFAULTS = {
  a: [6, 0, 0], // the first spin: j, m, n
  b: [1, 0, 0], // the second spin
  tilt: 90, // degrees between the two spins' axes
  total: -1, // keep one total spin J; -1 keeps them all
  threads: 5000,
  width: 0.85, // half-width of a thread, CSS pixels
  exposure: 1.0,
  glow: 0.7,
  crest: 0.3, // how dark the zero crossings of the wave are
  contrast: 1.3,
  blur: 0.4, // depth of field
};

const SEGMENTS = 200;

export class Hyperspin {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{params?: object, motion?: object, globe?: HTMLCanvasElement, onChange?: Function, maxThreads?: number}} options
   */
  constructor(canvas, { params = {}, motion = {}, globe = null, onChange = null, maxThreads = 9000 } = {}) {
    this.canvas = canvas;
    this.params = { ...DEFAULTS, ...params };
    this.motion = { playing: true, tumble: 4, turn: 2, flow: 0.05, couple: 0.012, orbit: 1.5, ...motion };
    this.onChange = onChange;
    this.maxThreads = maxThreads;
    this.auto = true; // lower the thread count when frames run slow
    this.quality = matchMedia('(max-width: 800px), (pointer: coarse)').matches ? 0.6 : 1;
    this.sharpness = 1; // share of the screen's own pixel density
    this.h = [1, 0, 0, 0]; // left factor: tumbles the whole sphere
    this.g = [1, 0, 0, 0]; // right factor: turns the state on its ordinary sphere
    this.tumbleAxis = [0, 0.92, 0.39];
    this.turnAxis = [0.5, 0.84, 0.21];
    this.phase = 0;
    this.tau = 0;
    this.insets = [0, 0];
    this.solo = null; // the highlighted circle, as a point [β, φ] of the ordinary sphere
    this.dirty = true;
    this.slow = 0;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 1);
    this.glow = new Glow(this.renderer, { levels: 5 });

    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 400);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(6.4, -5.6, 3.3);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.5;
    this.controls.maxDistance = 40;
    // The controls move the view from inside their own event handlers, so ask for a redraw whenever they do.
    this.controls.addEventListener('change', () => { this.dirty = true; });

    this.field = new SpinField(maxThreads);
    this.build();
    this.configure();

    this.globe = globe;
    if (globe) this.bindGlobe();

    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    this.resize();
    this.frame();
    for (let i = 0; i < 90; i++) this.advance(0.1); // open on two clean rings, nine seconds into the motion
    this.last = performance.now();
    this.pending = requestAnimationFrame(this.loop);
  }

  build() {
    const points = SEGMENTS + 1;
    const t = new Float32Array(points * 2), side = new Float32Array(points * 2);
    const index = new Uint16Array(SEGMENTS * 6);
    for (let s = 0; s < points; s++) {
      t[2 * s] = t[2 * s + 1] = s / SEGMENTS;
      side[2 * s] = -1;
      side[2 * s + 1] = 1;
    }
    for (let s = 0; s < SEGMENTS; s++) index.set([2 * s, 2 * s + 1, 2 * s + 2, 2 * s + 1, 2 * s + 3, 2 * s + 2], s * 6);
    const strip = { t: new THREE.BufferAttribute(t, 1), side: new THREE.BufferAttribute(side, 1), index: new THREE.BufferAttribute(index, 1) };

    const n = this.maxThreads;
    const base = new Float32Array(n * 2), rand = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      base[2 * i] = this.field.beta[i];
      base[2 * i + 1] = this.field.phi[i];
      rand[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      if (rand[i] < 0) rand[i] += 1;
    }
    this.wave = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2);
    this.wave.setUsage(THREE.DynamicDrawUsage);

    const geometry = (attributes) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('aT', strip.t);
      g.setAttribute('aSide', strip.side);
      g.setIndex(strip.index);
      for (const [name, attribute] of Object.entries(attributes)) g.setAttribute(name, attribute);
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 8);
      return g;
    };
    this.threads = geometry({
      aBase: new THREE.InstancedBufferAttribute(base, 2), aField: this.wave, aRand: new THREE.InstancedBufferAttribute(rand, 1),
    });
    this.soloBase = new THREE.InstancedBufferAttribute(new Float32Array(2), 2);
    this.soloBase.setUsage(THREE.DynamicDrawUsage);
    this.soloWave = new THREE.InstancedBufferAttribute(new Float32Array([1, 0]), 2);
    this.soloGeometry = geometry({
      aBase: this.soloBase, aField: this.soloWave, aRand: new THREE.InstancedBufferAttribute(new Float32Array([0.5]), 1),
    });
    this.soloGeometry.instanceCount = 1;

    // Values shared by both materials are shared by reference.
    this.shared = {
      uTurn: { value: new THREE.Matrix4() }, uViewport: { value: new THREE.Vector2(1, 1) },
      uTwoN: { value: 0 }, uPhase: { value: 0 }, uFocus: { value: 8 }, uBlur: { value: 0 },
      uFade: { value: new THREE.Vector2(2.5, 5.2) }, uHaze: { value: 0.1 },
      uWarm: { value: new THREE.Vector3(1.25, 0.86, 0.28) }, uCool: { value: new THREE.Vector3(0.33, 0.47, 0.72) },
      uSoloTint: { value: new THREE.Vector3(1.0, 0.95, 0.82) }, uBalance: { value: 0.4 },
      uEven: { value: 0.35 }, uSwell: { value: 0 },
    };
    const material = (own) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: THREAD_VERTEX, fragmentShader: THREAD_FRAGMENT,
      uniforms: { ...this.shared, ...own },
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this.material = material({
      uWidth: { value: 1 }, uGain: { value: 1 }, uContrast: { value: 1.5 }, uCrest: { value: 0.35 }, uSolo: { value: 0 },
    });
    this.soloMaterial = material({
      uWidth: { value: 2 }, uGain: { value: 1 }, uContrast: { value: 1 }, uCrest: { value: 0 }, uSolo: { value: 1 },
    });

    this.scene = new THREE.Scene();
    this.mesh = new THREE.Mesh(this.threads, this.material);
    this.soloMesh = new THREE.Mesh(this.soloGeometry, this.soloMaterial);
    this.mesh.frustumCulled = this.soloMesh.frustumCulled = false;
    this.soloMesh.visible = false;
    this.scene.add(this.mesh, this.soloMesh);
  }

  get active() {
    return Math.max(200, Math.min(this.maxThreads, Math.round(this.params.threads * this.quality)));
  }

  /** Recompute the wave's tables after the spins, the tilt, or the thread count change. */
  configure() {
    const p = this.params;
    for (const spin of [p.a, p.b]) {
      spin[0] = Math.max(0, Math.min(6, Math.round(spin[0] * 2) / 2));
      spin[1] = legal(spin[0], spin[1]);
      spin[2] = legal(spin[0], spin[2]);
    }
    this.field.configure(p, this.active);
    this.threads.instanceCount = this.field.active;
    this.jump = true; // let the exposure follow at once
    this.dirty = true;
  }

  set(patch) {
    const before = JSON.stringify([this.params.a, this.params.b, this.params.tilt, this.params.total, this.params.threads]);
    Object.assign(this.params, patch);
    const after = JSON.stringify([this.params.a, this.params.b, this.params.tilt, this.params.total, this.params.threads]);
    if (before !== after) this.configure();
    this.dirty = true;
    this.onChange?.(this.params);
  }

  invalidate() {
    this.dirty = true;
  }

  /** Leave room for panels at the left and right, in CSS pixels. */
  setInsets(left, right) {
    this.insets = [left, right];
    this.resize();
  }

  resize() {
    const w = Math.max(2, this.canvas.clientWidth), h = Math.max(2, this.canvas.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, 2) * this.sharpness;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.glow.setSize(w * ratio, h * ratio);
    this.shared.uViewport.value.set(w * ratio, h * ratio);
    this.ratio = ratio;
    this.camera.aspect = w / h;
    const shift = (this.insets[0] - this.insets[1]) / 2;
    this.camera.setViewOffset(w, h, -shift, 0, w, h);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Set the eye's distance so the lit part fills the free area. */
  frame(radius = 2.6) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const free = Math.max(120, w - this.insets[0] - this.insets[1]);
    const half = Math.tan((this.camera.fov * RAD) / 2);
    const distance = radius / (half * Math.min(1, free / h));
    this.camera.position.setLength(distance);
    this.controls.update();
    this.dirty = true;
  }

  /** Move everything forward by dt seconds. */
  advance(dt) {
    const m = this.motion;
    if (m.tumble) this.h = qunit(qmul(versor(this.tumbleAxis, m.tumble * RAD * dt), this.h));
    if (m.turn) this.g = qunit(qmul(versor(this.turnAxis, 0.5 * m.turn * RAD * dt), this.g));
    this.phase = (this.phase + TAU * m.flow * dt) % TAU;
    this.tau += m.couple * dt;
    this.dirty = true;
  }

  loop(now) {
    this.pending = requestAnimationFrame(this.loop);
    const elapsed = (now - this.last) / 1000;
    this.last = now;
    if (document.hidden) return;
    const dt = Math.min(0.1, Math.max(0, elapsed));
    const playing = this.motion.playing;
    this.controls.autoRotate = playing && this.motion.orbit !== 0;
    this.controls.autoRotateSpeed = this.motion.orbit / 6;
    if (playing) this.advance(dt);
    const moved = this.controls.update(dt);
    if (!this.dirty && !moved) return;
    this.render();
    if (playing && this.auto) this.pace(elapsed);
  }

  /** Trade threads, then sharpness, for speed when frames run slow; take them back when there is room. */
  pace(elapsed) {
    if (elapsed > 0.5) return; // a pause, such as a hidden tab, says nothing about speed
    this.slow = this.slow * 0.9 + elapsed * 0.1;
    this.sincePace = (this.sincePace || 0) + 1;
    if (this.sincePace < (this.slow > 0.06 ? 12 : 40)) return;
    this.sincePace = 0;
    if (this.slow > 0.03) {
      if (this.quality > 0.3) {
        this.quality = Math.max(0.3, this.quality * (this.slow > 0.06 ? 0.6 : 0.8));
        this.configure();
      } else if (this.sharpness > 0.5) {
        this.sharpness = Math.max(0.5, this.sharpness - 0.25);
        this.resize();
      }
    } else if (this.slow < 0.019) {
      if (this.sharpness < 1) {
        this.sharpness = Math.min(1, this.sharpness + 0.25);
        this.resize();
      } else if (this.quality < 1) {
        this.quality = Math.min(1, this.quality * 1.15);
        this.configure();
      }
    }
  }

  render() {
    const p = this.params, f = this.field, u = this.shared;
    f.evaluate(this.tau, this.wave.array);
    this.wave.needsUpdate = true;

    const turn = u.uTurn.value.elements, gc = qconj(this.g);
    for (let c = 0; c < 4; c++) {
      const e = [0, 0, 0, 0];
      e[c] = 1;
      const v = qmul(qmul(this.h, e), gc);
      turn[c * 4] = v[0]; turn[c * 4 + 1] = v[1]; turn[c * 4 + 2] = v[2]; turn[c * 4 + 3] = v[3];
    }
    u.uTwoN.value = 2 * f.N;
    u.uPhase.value = this.phase;
    u.uFocus.value = this.camera.position.length();
    u.uBlur.value = p.blur * 5 * this.ratio;

    // Expose for how much of the sphere is lit, so a single ring and a full weave both read well.
    const wave = this.wave.array;
    let sum = 0;
    for (let i = 0; i < f.active; i++) {
      const lit = wave[2 * i] * wave[2 * i] + wave[2 * i + 1] * wave[2 * i + 1];
      sum += lit ** p.contrast * Math.min(1, Math.max(0, (lit - 0.02) / 0.2));
    }
    const share = Math.max(0.004, sum / f.active);
    this.share = this.share && !this.jump ? this.share + (share - this.share) * 0.08 : share;
    this.jump = false;

    const m = this.material.uniforms;
    m.uWidth.value = p.width * this.ratio;
    m.uGain.value = 0.3 * (3600 / f.active) * Math.min(2.5, Math.max(0.35, (0.06 / this.share) ** 0.65));
    m.uContrast.value = p.contrast;
    m.uCrest.value = p.crest;

    this.soloMesh.visible = !!this.solo;
    if (this.solo) {
      this.soloBase.array.set(this.solo);
      this.soloBase.needsUpdate = true;
      const s = this.soloMaterial.uniforms;
      s.uWidth.value = p.width * this.ratio * 2.2;
      s.uGain.value = 1.6;
    }

    this.renderer.setRenderTarget(this.glow.scene);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.glow.render({ exposure: p.exposure, glow: p.glow, vignette: 0.55, tint: [1.0, 0.9, 0.74] });
    this.dirty = false;
    if (this.globe) this.drawGlobe();
  }

  /** Draw one finished frame at full thread count, for saving. */
  still() {
    const quality = this.quality, sharpness = this.sharpness;
    if (quality !== 1) { this.quality = 1; this.configure(); }
    if (sharpness !== 1) { this.sharpness = 1; this.resize(); }
    this.render();
    if (quality !== 1) { this.quality = quality; this.configure(); }
    if (sharpness !== 1) { this.sharpness = sharpness; this.resize(); }
    this.dirty = true;
  }

  // ---- the ordinary sphere: one dot for every circle ---------------------------------

  bindGlobe() {
    const globe = this.globe;
    this.globeContext = globe.getContext('2d');
    this.globeTilt = 0.38;
    let drag = null;
    const local = (event) => {
      const box = globe.getBoundingClientRect();
      const R = box.width * 0.43;
      return [(event.clientX - box.left - box.width / 2) / R, -(event.clientY - box.top - box.height / 2) / R, R];
    };
    const point = (event) => {
      const [x, y] = local(event);
      const r2 = x * x + y * y;
      if (r2 > 1) return null;
      // screen (x right, y up, z toward the eye) back to the sphere's own frame, then to the state's frame
      const z = Math.sqrt(1 - r2), ct = Math.cos(this.globeTilt), st = Math.sin(this.globeTilt);
      const seen = [y * ct + z * st, x, -y * st + z * ct];
      const n = qturn(qconj(this.g), seen);
      return [Math.acos(Math.max(-1, Math.min(1, n[0]))), Math.atan2(n[1], n[2])];
    };
    globe.addEventListener('pointerdown', (event) => {
      try { globe.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer cannot be captured */ }
      drag = local(event);
    });
    globe.addEventListener('pointermove', (event) => {
      if (drag) {
        const [x, y, R] = local(event);
        const dx = x - drag[0], dy = y - drag[1];
        drag = [x, y, R];
        const ct = Math.cos(this.globeTilt), st = Math.sin(this.globeTilt);
        const up = [ct, 0, -st], right = [0, 1, 0];
        // dragging right turns the near side to the right; dragging up turns it up
        const spin = qmul(versor(up, -dx / 2), versor(right, dy / 2));
        this.g = qunit(qmul(spin, this.g));
        this.globeHeld = true;
      }
      this.solo = point(event);
      this.dirty = true;
    });
    const release = () => { drag = null; };
    globe.addEventListener('pointerup', release);
    globe.addEventListener('pointercancel', release);
    globe.addEventListener('pointerleave', () => {
      if (!drag) { this.solo = null; this.dirty = true; }
    });
  }

  drawGlobe() {
    const canvas = this.globe, ctx = this.globeContext, f = this.field;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.round(canvas.clientWidth * ratio);
    if (!size) return;
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.clearRect(0, 0, size, size);
    const R = size * 0.43, cx = size / 2, cy = size / 2;
    const ct = Math.cos(this.globeTilt), st = Math.sin(this.globeTilt);
    const ex = qturn(this.g, [1, 0, 0]), ey = qturn(this.g, [0, 1, 0]), ez = qturn(this.g, [0, 0, 1]);
    const n = f.active, wave = this.wave.array, normal = f.normal;
    const LEVELS = 10;
    const front = Array.from({ length: LEVELS }, () => []), back = [];
    for (let i = 0; i < n; i++) {
      const a = normal[3 * i], b = normal[3 * i + 1], c = normal[3 * i + 2];
      const pole = a * ex[0] + b * ey[0] + c * ez[0], side = a * ex[1] + b * ey[1] + c * ez[1], near = a * ex[2] + b * ey[2] + c * ez[2];
      const x = side, y = pole * ct - near * st, z = pole * st + near * ct;
      const lit = wave[2 * i] ** 2 + wave[2 * i + 1] ** 2;
      const level = Math.min(LEVELS - 1, Math.floor(Math.pow(lit, 0.75) * LEVELS));
      if (z >= 0) front[level].push(cx + x * R, cy - y * R);
      else if (level > 1) back.push(cx + x * R, cy - y * R);
    }
    const dot = Math.max(0.8 * ratio, R * Math.sqrt(3.4 / n));
    const fill = (points, radius, style) => {
      ctx.fillStyle = style;
      ctx.beginPath();
      for (let k = 0; k < points.length; k += 2) {
        ctx.moveTo(points[k] + radius, points[k + 1]);
        ctx.arc(points[k], points[k + 1], radius, 0, TAU);
      }
      ctx.fill();
    };
    fill(back, dot * 0.6, 'rgba(212, 175, 55, 0.16)');
    for (let level = 0; level < LEVELS; level++) {
      const t = level / (LEVELS - 1);
      fill(front[level], dot * (0.62 + 0.5 * t), `rgba(${Math.round(190 + 60 * t)}, ${Math.round(150 + 70 * t)}, ${Math.round(40 + 110 * t)}, ${0.13 + 0.87 * t})`);
    }
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.4)';
    ctx.lineWidth = ratio;
    ctx.beginPath();
    ctx.arc(cx, cy, R + 2.5 * ratio, 0, TAU);
    ctx.stroke();
    if (this.solo) {
      const [beta, phi] = this.solo;
      const a = Math.cos(beta), b = Math.sin(beta) * Math.sin(phi), c = Math.sin(beta) * Math.cos(phi);
      const pole = a * ex[0] + b * ey[0] + c * ez[0], side = a * ex[1] + b * ey[1] + c * ez[1], near = a * ex[2] + b * ey[2] + c * ez[2];
      ctx.strokeStyle = '#fff6dc';
      ctx.lineWidth = 1.5 * ratio;
      ctx.beginPath();
      ctx.arc(cx + side * R, cy - (pole * ct - near * st) * R, 5 * ratio, 0, TAU);
      ctx.stroke();
    }
  }
}
