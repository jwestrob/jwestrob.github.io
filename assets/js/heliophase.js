// Heliophase: a sphere of points pushed in and out by two spherical harmonics,
// with a line between any two neighbors that the wave moves in opposite directions.
//
// The points sit on a sunflower lattice. "Neighbors" are the next few points along
// the sunflower's spiral, which lie far apart on the sphere, so the lines cross the
// ball and the figure reads as a burst of rays. The two harmonics trade places over
// a few seconds and the rays grow and fall back.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Glow } from './glow.js';

const TAU = Math.PI * 2;
const GOLDEN = (1 + Math.sqrt(5)) / 2;

/**
 * The latitude part of the spherical harmonic Y_l^m, with its normalization:
 * sqrt((2l+1)/(4π) · (l−m)!/(l+m)!) · P_l^m(cos θ), for m ≥ 0.
 */
export function legendre(l, m, theta) {
  if (m > l) return 0;
  const x = Math.cos(theta), s = Math.sin(theta);
  let pmm = Math.sqrt(1 / (4 * Math.PI));
  for (let k = 1; k <= m; k++) pmm *= -Math.sqrt((2 * k + 1) / (2 * k)) * s;
  if (l === m) return pmm;
  let prev = pmm, here = Math.sqrt(2 * m + 3) * x * pmm;
  for (let k = m + 2; k <= l; k++) {
    const a = Math.sqrt((4 * k * k - 1) / (k * k - m * m));
    const b = Math.sqrt(((k - 1) * (k - 1) - m * m) / (4 * (k - 1) * (k - 1) - 1));
    const next = a * (x * here - b * prev);
    prev = here;
    here = next;
  }
  return here;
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

const RAY_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 uOrder;     // m of each harmonic
uniform vec2 uShare;     // how much of each harmonic is present
uniform float uAmp;
uniform float uTurn;     // angle of the turn through the fourth dimension
uniform float uLens;
uniform vec2 uViewport;  // drawing buffer, pixels
uniform float uWidth;    // half-width of a line, pixels
uniform float uGain;
uniform float uDepth;    // distance from the eye to the center
in vec2 aCorner;         // which end of the line, and which side of it
in vec4 aA;              // one point: θ, φ, and the latitude profile of each harmonic there
in vec4 aB;              // its neighbor
out float vAcross;
out float vLight;

// Where the wave puts a point, and whether it pushed it out (h > 0) or pulled it in.
vec3 place(vec4 s, out float h) {
  vec2 phase = uOrder * s.y;
  float re = uShare.x * s.z * cos(phase.x) + uShare.y * s.w * cos(phase.y);
  float im = uShare.x * s.z * sin(phase.x) + uShare.y * s.w * sin(phase.y);
  h = uAmp * sqrt(re * re + im * im) * sign(re);
  float st = sin(s.x);
  vec3 p = (1.0 + h) * vec3(st * cos(s.y), st * sin(s.y), cos(s.x));
  float c = cos(uTurn), sn = sin(uTurn);
  vec3 turned = vec3(p.x * c, p.y * c + p.z * sn, -p.y * sn + p.z * c);
  return turned * (5.0 / (2.0 + uLens * p.x * sn));
}

void main() {
  float hA, hB;
  vec3 a = place(aA, hA), b = place(aB, hB);
  if ((hA > 0.0) == (hB > 0.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // both moved the same way: no line
  vec4 mvA = modelViewMatrix * vec4(a, 1.0), mvB = modelViewMatrix * vec4(b, 1.0);
  vec4 clipA = projectionMatrix * mvA, clipB = projectionMatrix * mvB;
  vec2 along = (clipB.xy / clipB.w - clipA.xy / clipA.w) * uViewport;
  float len = length(along);
  vec2 normal = len > 1e-6 ? vec2(-along.y, along.x) / len : vec2(0.0);
  bool far = aCorner.x > 0.5;
  vec4 clip = far ? clipB : clipA;
  clip.xy += normal * aCorner.y * uWidth * 2.0 / uViewport * clip.w;
  gl_Position = clip;
  float depth = -(far ? mvB.z : mvA.z);
  vAcross = aCorner.y;
  vLight = uGain * mix(1.0, 0.62, clamp((depth - uDepth) / 12.0 + 0.5, 0.0, 1.0));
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

export const DEFAULTS = {
  degree: 18, // l, shared by both harmonics
  first: 12, // m of the first harmonic
  second: 9, // m of the second
  amp: 0.5,
  points: 3000,
  reach: 25, // how many neighbors along the spiral each point is tied to
  lens: 0,
  width: 0.85,
  exposure: 1,
  glow: 0.35,
  gain: 0.13, // light in each line
  keep: 0.85, // how firmly the gold holds where lines pile up, against burning to white
};

export class Heliophase {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{params?: object, motion?: object, onChange?: Function}} options
   */
  constructor(canvas, { params = {}, motion = {}, onChange = null } = {}) {
    this.canvas = canvas;
    this.params = { ...DEFAULTS, ...params };
    this.motion = { playing: true, trade: 0.9, spin: 1, turn: 0, ...motion };
    this.onChange = onChange;
    this.clock = 0; // seconds of trading between the two harmonics
    this.spun = 0; // seconds of spinning
    this.turned = 0; // angle of the turn through the fourth dimension
    this.insets = [0, 0];
    this.dirty = true;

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

    this.uniforms = {
      uOrder: { value: new THREE.Vector2() }, uShare: { value: new THREE.Vector2(0, 1) }, uAmp: { value: 0.5 },
      uTurn: { value: 0 }, uLens: { value: 0 }, uViewport: { value: new THREE.Vector2(1, 1) },
      uWidth: { value: 1 }, uGain: { value: 0.1 }, uDepth: { value: 14 },
      uColor: { value: new THREE.Vector3(1.0, 0.68, 0.08) },
    };
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: RAY_VERTEX, fragmentShader: RAY_FRAGMENT, uniforms: this.uniforms,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this.scene = new THREE.Scene();
    this.mesh = null;
    this.rebuild();

    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    this.resize();
    this.frame();
    this.last = performance.now();
    this.pending = requestAnimationFrame(this.loop);
  }

  /** Lay out the points, tie each to its neighbors along the spiral, and tabulate both harmonics. */
  rebuild() {
    const p = this.params;
    p.degree = Math.max(0, Math.min(30, Math.round(p.degree)));
    p.first = Math.max(0, Math.min(30, Math.round(p.first)));
    p.second = Math.max(0, Math.min(30, Math.round(p.second)));
    const n = Math.max(200, Math.round(p.points)), reach = Math.max(1, Math.round(p.reach));

    // θ, φ, and the latitude profile of each harmonic at every point
    const seat = new Float32Array(n * 4);
    const scale = [tall(p.first), tall(p.second)];
    for (let i = 0; i < n; i++) {
      const k = i + 0.5, theta = Math.acos(1 - (2 * k) / n);
      seat[4 * i] = theta;
      seat[4 * i + 1] = ((TAU * k) / (GOLDEN * GOLDEN)) % TAU;
      seat[4 * i + 2] = scale[0] * legendre(p.degree, p.first, theta);
      seat[4 * i + 3] = scale[1] * legendre(p.degree, p.second, theta);
    }
    const a = new Float32Array(n * reach * 4), b = new Float32Array(n * reach * 4);
    for (let i = 0; i < n; i++) {
      for (let d = 1; d <= reach; d++) {
        const at = (i * reach + d - 1) * 4, j = (i + d) % n;
        for (let c = 0; c < 4; c++) {
          a[at + c] = seat[4 * i + c];
          b[at + c] = seat[4 * j + c];
        }
      }
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2));
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 1, 3, 2]), 1));
    geometry.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
    geometry.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
    geometry.instanceCount = n * reach;
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12);
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.uniforms.uOrder.value.set(p.first, p.second);
    this.lines = n * reach;
    this.key = JSON.stringify([p.degree, p.first, p.second, n, reach]);
    this.dirty = true;
  }

  set(patch) {
    Object.assign(this.params, patch);
    const p = this.params;
    const key = JSON.stringify([Math.round(p.degree), Math.round(p.first), Math.round(p.second), Math.max(200, Math.round(p.points)), Math.max(1, Math.round(p.reach))]);
    if (key !== this.key) this.rebuild();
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
    this.dirty = true;
  }

  /** Set the eye's distance so the burst fills the free area. */
  frame() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const free = Math.max(120, w - this.insets[0] - this.insets[1]);
    this.camera.position.setLength(14 / Math.min(1, Math.max(0.45, (free / h) * 1.15)));
    this.controls.update();
    this.dirty = true;
  }

  /** Move everything forward by dt seconds. */
  advance(dt) {
    const m = this.motion;
    this.clock += m.trade * dt;
    this.spun += m.spin * dt;
    this.turned += m.turn * dt;
    this.dirty = true;
  }

  loop(now) {
    this.pending = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (document.hidden) return;
    if (this.motion.playing) this.advance(dt);
    const moved = this.controls.update(dt);
    if (!this.dirty && !moved) return;
    this.render();
  }

  render() {
    const p = this.params, u = this.uniforms;
    // The two harmonics trade places: all of one, then all of the other.
    const blend = Math.sin(this.clock);
    u.uShare.value.set(blend, Math.sqrt(1 - blend * blend));
    u.uAmp.value = p.amp;
    u.uTurn.value = this.turned;
    u.uLens.value = p.lens;
    u.uWidth.value = p.width * this.ratio;
    u.uGain.value = p.gain * Math.sqrt(75000 / this.lines);
    u.uDepth.value = this.camera.position.length();
    this.mesh.rotation.set(0.11 * this.spun, 0.25 * this.spun, 0);
    this.renderer.setRenderTarget(this.glow.scene);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.glow.render({ exposure: p.exposure, glow: p.glow, vignette: 0.4, tint: [1.0, 0.8, 0.45], keepHue: p.keep });
    this.dirty = false;
  }

  /** Draw one finished frame, for saving. */
  still() {
    this.render();
  }
}
