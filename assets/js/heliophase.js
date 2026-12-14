// Heliophase: a sphere of points pushed in and out by two spherical harmonics,
// with a line between any two neighbors that the wave moves in opposite directions.
//
// The points sit on a sunflower lattice. "Neighbors" are the next few points along
// the sunflower's spiral, which lie far apart on the sphere, so the lines cross the
// ball and the figure reads as a burst of rays. The two harmonics trade places over
// a few seconds and the rays grow and fall back.
//
// The star can also be struck. A strike raises a bump that spreads into a ring,
// gathers again on the far side, and comes back, as a wave does on a sphere.
//
// The wave's height at every point is worked out here, once per frame, and handed to
// the GPU in a small texture. The GPU only decides which lines to draw and draws them.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Glow } from './glow.js';

const TAU = Math.PI * 2;
const GOLDEN = (1 + Math.sqrt(5)) / 2;
const ROW = 1024; // points per row of the texture that carries them to the GPU

/** The sunflower's angle between one point and the next, in degrees: 137.5078. */
export const GOLDEN_ANGLE = 360 / (GOLDEN * GOLDEN);

/**
 * The latitude part of the spherical harmonic Y_l^m, with its normalization:
 * sqrt((2l+1)/(4π) · (l−m)!/(l+m)!) · P_l^m(cos θ), for m ≥ 0.
 */
export function legendre(l, m, theta) {
  return profile(l, m)(Math.cos(theta), Math.sin(theta));
}

/** The same thing prepared once for use at many latitudes: returns f(cos θ, sin θ). */
export function profile(l, m) {
  if (m > l) return () => 0;
  let head = Math.sqrt(1 / (4 * Math.PI));
  for (let k = 1; k <= m; k++) head *= -Math.sqrt((2 * k + 1) / (2 * k));
  const first = Math.sqrt(2 * m + 3);
  const a = [], b = [];
  for (let k = m + 2; k <= l; k++) {
    a.push(Math.sqrt((4 * k * k - 1) / (k * k - m * m)));
    b.push(Math.sqrt(((k - 1) * (k - 1) - m * m) / (4 * (k - 1) * (k - 1) - 1)));
  }
  return (x, s) => {
    const pmm = head * s ** m;
    if (l === m) return pmm;
    let prev = pmm, here = first * x * pmm;
    for (let i = 0; i < a.length; i++) {
      const next = a[i] * (x * here - b[i] * prev);
      prev = here;
      here = next;
    }
    return here;
  };
}

/**
 * The piece has always drawn its harmonics taller than the textbook ones, by the
 * factor (2m)!!/(2m−1)!!. The long rays depend on it, so it is kept.
 */
export function tall(m) {
  let factor = 1;
  for (let k = 1; k <= m; k++) factor *= (2 * k) / (2 * k - 1);
  return factor;
}

// ---- ring waves -------------------------------------------------------------
// A bump on a sphere is a sum of the zonal harmonics P_l(cos γ) about its center,
// γ being the angle from the center. Under the wave equation each one swings at its
// own rate, sqrt(l(l+1)), and that is all it takes: the bump opens into a ring,
// closes on the far side, and returns upside down.

const RING_DEGREES = 32; // the highest l kept
const RING_STEPS = 400; // samples of γ from 0 to π
const ZONAL = (() => {
  const table = new Float32Array((RING_DEGREES + 1) * RING_STEPS);
  for (let k = 0; k < RING_STEPS; k++) {
    const x = Math.cos((Math.PI * k) / (RING_STEPS - 1));
    let prev = 1, here = x;
    table[k] = 1;
    table[RING_STEPS + k] = x;
    for (let l = 1; l < RING_DEGREES; l++) {
      const next = ((2 * l + 1) * x * here - l * prev) / (l + 1);
      prev = here;
      here = next;
      table[(l + 1) * RING_STEPS + k] = next;
    }
  }
  return table;
})();

/** The rate at which the zonal harmonic of degree l swings, for a wave that crosses one radian a second. */
export const ringRate = (l) => Math.sqrt(l * (l + 1));

/**
 * How much of each degree a bump of the given width holds, scaled so the bump starts
 * one unit tall. The uniform part (l = 0) is left out, so the star keeps its size.
 */
export function bumpShares(spread) {
  const sigma = (spread * Math.PI) / 180;
  const share = new Float32Array(RING_DEGREES + 1);
  let total = 0;
  for (let l = 1; l <= RING_DEGREES; l++) {
    share[l] = (2 * l + 1) * Math.exp((-l * (l + 1) * sigma * sigma) / 2);
    total += share[l];
  }
  for (let l = 1; l <= RING_DEGREES; l++) share[l] /= total;
  return share;
}

class Ring {
  constructor(center, strength, spread, life) {
    this.center = center; // a unit vector in the figure's own frame
    this.strength = strength;
    this.life = life; // seconds for the ringing to fall to 1/e
    this.age = 0;
    this.share = bumpShares(spread);
    this.profile = new Float32Array(RING_STEPS);
    this.seat = null;
  }

  /** Find where each point of the lattice falls along the profile. */
  place(dirs, n) {
    const [cx, cy, cz] = this.center, seat = new Float32Array(n), top = RING_STEPS - 1.001;
    for (let i = 0; i < n; i++) {
      const dot = dirs[3 * i] * cx + dirs[3 * i + 1] * cy + dirs[3 * i + 2] * cz;
      seat[i] = Math.min(top, (Math.acos(Math.max(-1, Math.min(1, dot))) / Math.PI) * (RING_STEPS - 1));
    }
    this.seat = seat;
  }

  /** The ring's shape now: height against angle from the struck point. Fine ripples die away first. */
  shape(speed) {
    const out = this.profile, t = this.age;
    out.fill(0);
    for (let l = 1; l <= RING_DEGREES; l++) {
      const c = this.strength * this.share[l] * Math.cos(speed * ringRate(l) * t) * Math.exp((-t / this.life) * (1 + (l * l) / 256));
      if (Math.abs(c) < 1e-6) continue;
      const row = l * RING_STEPS;
      for (let k = 0; k < RING_STEPS; k++) out[k] += c * ZONAL[row + k];
    }
  }

  get spent() {
    return this.age > 5 * this.life;
  }
}

// ---- drawing ----------------------------------------------------------------

const SHARED = /* glsl */ `
precision highp float;
precision highp int;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform highp sampler2D uPoints; // one texel per point: its direction, and how far the wave has moved it
uniform float uTurn;     // angle of the turn through the fourth dimension
uniform float uLens;
uniform vec2 uViewport;  // drawing buffer, pixels
uniform float uDepth;    // distance from the eye to the center

vec4 point(int i) { return texelFetch(uPoints, ivec2(i % ${ROW}, i / ${ROW}), 0); }

// Where the wave puts a point: out along its own direction for h > 0, in for h < 0.
vec3 place(vec4 s) {
  vec3 p = (1.0 + s.w) * s.xyz;
  float c = cos(uTurn), sn = sin(uTurn);
  vec3 turned = vec3(p.x * c, p.y * c + p.z * sn, -p.y * sn + p.z * c);
  return turned * (5.0 / (2.0 + uLens * p.x * sn));
}

float farther(float depth) { return mix(1.0, 0.62, clamp((depth - uDepth) / 12.0 + 0.5, 0.0, 1.0)); }
`;

const RAY_VERTEX = /* glsl */ `${SHARED}
uniform int uCount;      // points
uniform int uNear;       // the nearest neighbor tied, counted along the spiral
uniform float uCalm;     // a point moved less than this counts as unmoved
uniform float uWidth;    // half-width of a line, pixels
uniform float uGain;
in vec2 aCorner;         // which end of the line, and which side of it
out float vAcross;
out float vLight;

void main() {
  int i = gl_InstanceID % uCount;
  int j = (i + uNear + gl_InstanceID / uCount) % uCount;
  vec4 A = point(i), B = point(j);
  // A line needs one point pushed out and the other pulled in.
  bool outA = A.w > uCalm, outB = B.w > uCalm, inA = A.w <= -uCalm, inB = B.w <= -uCalm;
  if (!((outA && inB) || (outB && inA))) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 a = place(A), b = place(B);
  vec4 mvA = modelViewMatrix * vec4(a, 1.0), mvB = modelViewMatrix * vec4(b, 1.0);
  vec4 clipA = projectionMatrix * mvA, clipB = projectionMatrix * mvB;
  vec2 along = (clipB.xy / clipB.w - clipA.xy / clipA.w) * uViewport;
  float len = length(along);
  vec2 normal = len > 1e-6 ? vec2(-along.y, along.x) / len : vec2(0.0);
  bool far = aCorner.x > 0.5;
  vec4 clip = far ? clipB : clipA;
  clip.xy += normal * aCorner.y * uWidth * 2.0 / uViewport * clip.w;
  gl_Position = clip;
  vAcross = aCorner.y;
  vLight = uGain * farther(-(far ? mvB.z : mvA.z));
}`;

const RAY_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uColor;
in float vAcross;
in float vLight;
out vec4 outColor;
void main() {
  float edge = 1.0 - vAcross * vAcross;
  outColor = vec4(uColor * (vLight * edge * edge), 1.0);
}`;

// A glint at each point the wave has pushed out, brighter the farther out it is.
const TIP_VERTEX = /* glsl */ `${SHARED}
uniform float uSize;     // radius of a glint, pixels
uniform float uGain;
in vec2 aCorner;
out vec2 vAt;
out float vLight;

void main() {
  vec4 P = point(gl_InstanceID);
  float lift = smoothstep(0.02, 0.6, P.w);
  if (lift <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 mv = modelViewMatrix * vec4(place(P), 1.0);
  vec4 clip = projectionMatrix * mv;
  vAt = vec2(aCorner.x * 2.0 - 1.0, aCorner.y);
  clip.xy += vAt * uSize * 2.0 / uViewport * clip.w;
  gl_Position = clip;
  vLight = uGain * lift * farther(-mv.z);
}`;

const TIP_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec3 uColor;
in vec2 vAt;
in float vLight;
out vec4 outColor;
void main() {
  float r2 = dot(vAt, vAt);
  outColor = vec4(uColor * (vLight * exp(-5.0 * r2) * (1.0 - smoothstep(0.7, 1.0, r2))), 1.0);
}`;

export const DEFAULTS = {
  degree: 18, // l of the first harmonic
  first: 12, // its m
  degree2: -1, // l of the second harmonic; −1 means the same as the first
  second: 9, // its m
  tilt: 0, // lean of the second harmonic's axis away from the first, degrees
  lean: 0, // how fast that leaning axis swings around the first, degrees a second
  amp: 0.5,
  points: 3000,
  angle: GOLDEN_ANGLE, // turn from one point to the next around the axis, degrees
  drift: 0, // how fast that turn creeps, degrees a minute
  near: 1, // the nearest and the farthest neighbor along the spiral that a point is tied to
  reach: 25,
  hit: 1.4, // how hard a strike is
  spread: 16, // how wide the bump it raises, degrees
  ring: 6, // how long the star rings, seconds
  rain: 0, // strikes per second, falling anywhere
  lens: 0,
  width: 0.85,
  exposure: 1,
  glow: 0.35,
  gain: 0.13, // light in each line
  keep: 0.85, // how firmly the gold holds where lines pile up, against burning to white
  tips: 0, // light in the glints at the ends of the rays
  trails: 0, // how long a line's light lingers, seconds
};

const whole = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)));

export class Heliophase {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{params?: object, motion?: object, onChange?: Function, onStrike?: Function}} options
   */
  constructor(canvas, { params = {}, motion = {}, onChange = null, onStrike = null } = {}) {
    this.canvas = canvas;
    this.params = { ...DEFAULTS, ...params };
    this.motion = { playing: true, trade: 0.9, spin: 1, turn: 0, pace: 1.1, ...motion };
    this.onChange = onChange;
    this.onStrike = onStrike;
    this.clock = 0; // seconds of trading between the two harmonics
    this.spun = 0; // seconds of spinning
    this.turned = 0; // angle of the turn through the fourth dimension
    this.leaned = 0; // degrees the second harmonic's axis has swung around
    this.swept = 0; // degrees the sunflower's turn has crept
    this.level = 1; // overall light, for fading between shapes
    this.rings = [];
    this.insets = [0, 0];
    this.dirty = true;
    this.afterglow = 0;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 1);
    this.glow = new Glow(this.renderer, { levels: 5 });

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    this.camera.position.set(0, 0, 14);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 60;
    // The controls move the view from inside their own event handlers, so ask for a redraw whenever they do.
    this.controls.addEventListener('change', () => { this.dirty = true; });

    const shared = {
      uPoints: { value: null }, uTurn: { value: 0 }, uLens: { value: 0 },
      uViewport: { value: new THREE.Vector2(1, 1) }, uDepth: { value: 14 },
      uColor: { value: new THREE.Vector3(1.0, 0.68, 0.08) },
    };
    this.uniforms = {
      ...shared, uCount: { value: 1 }, uNear: { value: 1 }, uCalm: { value: 0 },
      uWidth: { value: 1 }, uGain: { value: 0.1 },
    };
    this.tipUniforms = { ...shared, uSize: { value: 3 }, uGain: { value: 0 } };
    const additive = {
      glslVersion: THREE.GLSL3, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    };
    this.material = new THREE.RawShaderMaterial({ ...additive, vertexShader: RAY_VERTEX, fragmentShader: RAY_FRAGMENT, uniforms: this.uniforms });
    this.tipMaterial = new THREE.RawShaderMaterial({ ...additive, vertexShader: TIP_VERTEX, fragmentShader: TIP_FRAGMENT, uniforms: this.tipUniforms });

    const corners = new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2);
    const order = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 1, 3, 2]), 1);
    const quads = () => {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('aCorner', corners);
      geometry.setIndex(order);
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12);
      return geometry;
    };
    this.scene = new THREE.Scene();
    this.figure = new THREE.Group(); // everything that spins together
    this.mesh = new THREE.Mesh(quads(), this.material);
    this.tipMesh = new THREE.Mesh(quads(), this.tipMaterial);
    this.mesh.frustumCulled = this.tipMesh.frustumCulled = false;
    this.figure.add(this.mesh, this.tipMesh);
    this.scene.add(this.figure);

    // A dark sheet laid over the last picture, for the lingering light.
    this.veil = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, depthTest: false, depthWrite: false }),
    );
    this.veil.frustumCulled = false;
    this.veilScene = new THREE.Scene();
    this.veilScene.add(this.veil);
    this.veilEye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.rebuild();

    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    this.resize();
    this.frame();
    this.bindStrike();
    this.last = performance.now();
    this.pending = requestAnimationFrame(this.loop);
  }

  /** Keep the settings in range, and read off the whole numbers. */
  tidy() {
    const p = this.params;
    p.degree = whole(p.degree, 0, 30);
    p.first = whole(p.first, 0, 30);
    p.second = whole(p.second, 0, 30);
    p.degree2 = whole(p.degree2, -1, 30);
    p.points = whole(p.points, 200, 8000);
    p.near = whole(p.near, 1, 60);
    p.reach = whole(p.reach, p.near, 60);
    return p;
  }

  /** Lay out the points, tabulate both harmonics on them, and size what the GPU draws. */
  rebuild() {
    const p = this.tidy(), n = p.points, strides = p.reach - p.near + 1;
    if (n !== this.n) {
      this.n = n;
      this.dirs = new Float32Array(n * 3);
      this.tables = Array.from({ length: 6 }, () => new Float32Array(n)); // profile, cos mφ, sin mφ for each harmonic
      this.heights = new Float32Array(n);
      const rows = Math.ceil(n / ROW);
      this.data = new Float32Array(ROW * rows * 4);
      this.texture?.dispose();
      this.texture = new THREE.DataTexture(this.data, ROW, rows, THREE.RGBAFormat, THREE.FloatType);
      this.texture.minFilter = this.texture.magFilter = THREE.NearestFilter;
      this.texture.generateMipmaps = false;
      this.uniforms.uPoints.value = this.texture; // the glints share this uniform
    }
    this.layout();
    this.mesh.geometry.instanceCount = n * strides;
    this.tipMesh.geometry.instanceCount = n;
    this.uniforms.uCount.value = n;
    this.uniforms.uNear.value = p.near;
    this.lines = n * strides;
    this.shapeKey = JSON.stringify([n, p.near, p.reach]);
    this.dirty = true;
  }

  /** Put the points on their spiral, then tabulate the harmonics there. */
  layout() {
    const p = this.params, n = this.n, dirs = this.dirs;
    const golden = Math.abs(p.angle - GOLDEN_ANGLE) < 1e-3;
    const step = (p.angle * Math.PI) / 180, crept = (this.swept * Math.PI) / 180;
    this.longitudes = this.longitudes?.length === n ? this.longitudes : new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i + 0.5, z = 1 - (2 * k) / n, s = Math.sqrt(Math.max(0, 1 - z * z));
      // The creep is counted from the middle of the spiral, so the two ends move alike.
      const phi = (golden ? ((TAU * k) / (GOLDEN * GOLDEN)) % TAU : (step * k) % TAU) + crept * (k - n / 2);
      this.longitudes[i] = phi;
      dirs[3 * i] = s * Math.cos(phi);
      dirs[3 * i + 1] = s * Math.sin(phi);
      dirs[3 * i + 2] = z;
      this.data[4 * i] = dirs[3 * i];
      this.data[4 * i + 1] = dirs[3 * i + 1];
      this.data[4 * i + 2] = dirs[3 * i + 2];
    }
    for (const ring of this.rings) ring.place(dirs, n);
    this.tabulate();
  }

  /** The latitude profile and the phase of each harmonic at every point. The second one may lean. */
  tabulate() {
    const p = this.params, n = this.n, dirs = this.dirs;
    const l2 = p.degree2 < 0 ? p.degree : p.degree2;
    const [PA, cA, sA, PB, cB, sB] = this.tables;
    const A = profile(p.degree, p.first), B = profile(l2, p.second);
    const tallA = tall(p.first), tallB = tall(p.second);
    const lean = (p.tilt * Math.PI) / 180, swing = (this.leaned * Math.PI) / 180;
    const ct = Math.cos(lean), st = Math.sin(lean), cw = Math.cos(swing), sw = Math.sin(swing);
    const leaning = p.tilt !== 0;
    for (let i = 0; i < n; i++) {
      const x = dirs[3 * i], y = dirs[3 * i + 1], z = dirs[3 * i + 2], phi = this.longitudes[i];
      PA[i] = tallA * A(z, Math.sqrt(Math.max(0, 1 - z * z)));
      cA[i] = Math.cos(p.first * phi);
      sA[i] = Math.sin(p.first * phi);
      if (!leaning) {
        PB[i] = tallB * B(z, Math.sqrt(Math.max(0, 1 - z * z)));
        cB[i] = Math.cos(p.second * phi);
        sB[i] = Math.sin(p.second * phi);
        continue;
      }
      // The same point seen from the leaning axis: swing about z, then lean about x.
      const u = x * cw + y * sw, v = -x * sw + y * cw;
      const v2 = v * ct + z * st, z2 = -v * st + z * ct;
      const along = Math.atan2(v2, u);
      PB[i] = tallB * B(z2, Math.sqrt(Math.max(0, 1 - z2 * z2)));
      cB[i] = Math.cos(p.second * along);
      sB[i] = Math.sin(p.second * along);
    }
    this.tableKey = JSON.stringify([p.degree, p.first, l2, p.second, p.tilt, p.angle]);
    this.dirty = true;
  }

  set(patch) {
    Object.assign(this.params, patch);
    const p = this.tidy(), l2 = p.degree2 < 0 ? p.degree : p.degree2;
    if (JSON.stringify([p.points, p.near, p.reach]) !== this.shapeKey) this.rebuild();
    else if (JSON.stringify([p.degree, p.first, l2, p.second, p.tilt, p.angle]) !== this.tableKey) {
      if (JSON.parse(this.tableKey)[5] !== p.angle) { this.swept = 0; this.layout(); } else this.tabulate();
    }
    this.dirty = true;
    this.onChange?.(this.params);
  }

  invalidate() {
    this.dirty = true;
  }

  setInsets(left, right) {
    this.insets = [left, right];
    this.resize();
  }

  resize() {
    const w = Math.max(2, this.canvas.clientWidth), h = Math.max(2, this.canvas.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.glow.setSize(w * ratio, h * ratio);
    this.uniforms.uViewport.value.set(w * ratio, h * ratio);
    this.ratio = ratio;
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, -(this.insets[0] - this.insets[1]) / 2, 0, w, h);
    this.camera.updateProjectionMatrix();
    this.warm = false; // the lingering light starts over
    this.dirty = true;
  }

  /** Set the eye's distance so the burst fills the free area. A shape may ask for a nearer or farther look. */
  frame(distance = this.distance ?? 14) {
    this.distance = distance;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const free = Math.max(120, w - this.insets[0] - this.insets[1]);
    this.camera.position.setLength(distance / Math.min(1, Math.max(0.45, (free / h) * 1.15)));
    this.controls.update();
    this.dirty = true;
  }

  // ---- striking ---------------------------------------------------------------

  /**
   * Strike the star. `center` is a direction in the figure's own frame; leave it out to strike anywhere.
   * `fallen` marks a strike of the rain, as against one made by hand. Returns the ring it starts.
   */
  strike(center = null, strength = this.params.hit, { silent = false, fallen = false } = {}) {
    const p = this.params;
    if (!center) {
      const z = 2 * Math.random() - 1, s = Math.sqrt(1 - z * z), phi = TAU * Math.random();
      center = [s * Math.cos(phi), s * Math.sin(phi), z];
    }
    const length = Math.hypot(center[0], center[1], center[2]) || 1;
    const ring = new Ring(center.map((c) => c / length), strength, p.spread, p.ring);
    ring.place(this.dirs, this.n);
    this.rings.push(ring);
    if (this.rings.length > 28) this.rings.shift();
    this.dirty = true;
    if (!silent) this.onStrike?.(ring, this.seen(ring.center), fallen);
    return ring;
  }

  /** Strike several places at once. Only a few of them are announced, so the sound is a chord and not a crash. */
  strikeAll(centers, strength = this.params.hit) {
    const every = Math.max(1, Math.ceil(centers.length / 4));
    centers.forEach((center, i) => this.strike(center, strength, { silent: i % every !== 0 }));
  }

  /** Let the ringing stop. */
  hush() {
    this.rings.length = 0;
    this.dirty = true;
  }

  /** Undo the creeping and swinging that have built up, as when a new shape is chosen. */
  settle() {
    this.swept = 0;
    this.leaned = 0;
    this.moved = true;
    this.dirty = true;
  }

  /** Where a direction of the figure appears: across the picture from −1 to 1, and how squarely it faces the eye. */
  seen(center) {
    this.figure.updateMatrixWorld();
    const world = new THREE.Vector3(center[0], center[1], center[2]).applyMatrix4(this.figure.matrixWorld).normalize();
    const eye = this.camera.position.clone().normalize();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    return { across: world.dot(right), facing: world.dot(eye), north: center[2] };
  }

  /** Strike the star where a line from the eye through this spot of the page meets it, or its edge if the line misses. */
  strikeAt(clientX, clientY, strength = this.params.hit) {
    const box = this.canvas.getBoundingClientRect();
    const spot = new THREE.Vector2(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2);
    const caster = new THREE.Raycaster();
    caster.setFromCamera(spot, this.camera);
    this.figure.updateMatrixWorld();
    const back = this.figure.matrixWorld.clone().invert();
    const from = caster.ray.origin.clone().applyMatrix4(back).multiplyScalar(0.4);
    const along = caster.ray.direction.clone().transformDirection(back);
    // Undo the turn through the fourth dimension, which squeezes x and rotates y into z.
    let c = Math.cos(this.turned);
    const sn = Math.sin(this.turned);
    if (Math.abs(c) < 0.12) c = c < 0 ? -0.12 : 0.12;
    const undo = (v) => v.set(v.x / c, v.y * c - v.z * sn, v.y * sn + v.z * c);
    undo(from);
    undo(along);
    // Nearest meeting of the line with the unit sphere; failing that, the point of the sphere nearest the line.
    const a = along.dot(along), b = from.dot(along), q = from.dot(from) - 1;
    const inside = b * b - a * q;
    const t = inside >= 0 ? (-b - Math.sqrt(inside)) / a : -b / a;
    const hit = from.addScaledVector(along, t).normalize();
    return this.strike([hit.x, hit.y, hit.z], strength);
  }

  /** A press and release in one place is a strike; a drag turns the view. */
  bindStrike() {
    let down = null;
    this.canvas.addEventListener('pointerdown', (event) => {
      down = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY, at: performance.now() } : null;
    });
    this.canvas.addEventListener('pointerup', (event) => {
      if (!down) return;
      const still = Math.hypot(event.clientX - down.x, event.clientY - down.y) < 6 && performance.now() - down.at < 450;
      down = null;
      if (still) this.strikeAt(event.clientX, event.clientY);
    });
    this.canvas.addEventListener('pointercancel', () => { down = null; });
  }

  // ---- time -------------------------------------------------------------------

  /** Move everything forward by dt seconds. */
  advance(dt) {
    const m = this.motion, p = this.params;
    this.clock += m.trade * dt;
    this.spun += m.spin * dt;
    this.turned += m.turn * dt;
    if (p.lean && p.tilt !== 0) { this.leaned = (this.leaned + p.lean * dt) % 360; this.stale = true; }
    if (p.drift) { this.swept += (p.drift / 60) * dt; this.moved = true; }
    for (const ring of this.rings) ring.age += dt;
    if (this.rings.some((ring) => ring.spent)) this.rings = this.rings.filter((ring) => !ring.spent);
    if (p.rain > 0 && Math.random() < p.rain * dt) this.strike(null, p.hit * (0.45 + 0.55 * Math.random()), { fallen: true });
    this.dirty = true;
  }

  loop(now) {
    this.pending = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (document.hidden) return;
    if (this.motion.playing) this.advance(dt);
    const moved = this.controls.update(dt);
    if (this.dirty || moved) this.afterglow = 6 * this.params.trails;
    else if (this.afterglow > 0) this.afterglow -= dt;
    else return;
    this.render(dt);
  }

  /** Work out how far the wave has moved every point, for this moment. */
  field() {
    if (this.moved) { this.layout(); this.moved = this.stale = false; }
    if (this.stale) { this.tabulate(); this.stale = false; }
    const p = this.params, n = this.n, data = this.data, heights = this.heights;
    const [PA, cA, sA, PB, cB, sB] = this.tables;
    // The two harmonics trade places: all of one, then all of the other.
    const s1 = Math.sin(this.clock), s2 = Math.sqrt(1 - s1 * s1), amp = p.amp;
    for (let i = 0; i < n; i++) {
      const a = s1 * PA[i], b = s2 * PB[i];
      const re = a * cA[i] + b * cB[i], im = a * sA[i] + b * sB[i];
      heights[i] = amp * Math.sqrt(re * re + im * im) * Math.sign(re);
    }
    for (const ring of this.rings) {
      ring.shape(this.motion.pace);
      const seat = ring.seat, shape = ring.profile;
      for (let i = 0; i < n; i++) {
        const u = seat[i], k = u | 0;
        heights[i] += shape[k] + (u - k) * (shape[k + 1] - shape[k]);
      }
    }
    for (let i = 0; i < n; i++) data[4 * i + 3] = heights[i];
    this.texture.needsUpdate = true;
  }

  /** How many lines the wave draws at this moment. Zero means it moves every pair of neighbors the same way. */
  lineCount() {
    const p = this.params, n = this.n, h = this.heights, calm = p.amp > 0 ? 0 : 0.004;
    let count = 0;
    for (let d = p.near; d <= p.reach; d++) {
      for (let i = 0; i < n; i++) {
        const a = h[i], b = h[(i + d) % n];
        if ((a > calm && b <= -calm) || (b > calm && a <= -calm)) count++;
      }
    }
    return count;
  }

  render(dt = 0) {
    const p = this.params, u = this.uniforms, t = this.tipUniforms, r = this.renderer;
    this.field();
    // With the harmonics switched off the star is at rest, and only a strike should draw lines.
    u.uCalm.value = p.amp > 0 ? 0 : 0.004;
    u.uTurn.value = this.turned;
    u.uLens.value = p.lens;
    u.uWidth.value = p.width * this.ratio;
    u.uDepth.value = this.camera.position.length();
    this.figure.rotation.set(0.11 * this.spun, 0.25 * this.spun, 0);
    this.tipMesh.visible = p.tips > 0;

    // Lingering light: keep part of the last picture and add the rest of this one.
    const linger = p.trails > 0 && this.warm;
    const kept = linger ? Math.exp(-dt / p.trails) : 0;
    const light = this.level * (1 - kept);
    u.uGain.value = p.gain * Math.sqrt(75000 / this.lines) * light;
    t.uGain.value = p.tips * Math.sqrt(3000 / this.n) * light;
    t.uSize.value = 3.2 * this.ratio;

    r.setRenderTarget(this.glow.scene);
    if (linger) {
      r.autoClear = false;
      this.veil.material.opacity = 1 - kept;
      r.render(this.veilScene, this.veilEye);
    }
    r.render(this.scene, this.camera);
    r.autoClear = true;
    this.warm = p.trails > 0;
    this.glow.render({ exposure: p.exposure, glow: p.glow, vignette: 0.4, tint: [1.0, 0.8, 0.45], keepHue: p.keep });
    this.dirty = false;
  }

  /** Draw one finished frame, for saving. */
  still() {
    this.render(0);
  }
}
