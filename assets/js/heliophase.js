// Heliophase: two spherical harmonics superposed on a sphere of gold sequins.
//
// The sequins sit on a sunflower lattice: each one is a golden angle around the
// axis from the last. The two waves lift every sequin and tilt it by the slope of
// the surface, so the lamps glint where the slope is right, as sunlight glitters
// on moving water.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Glow } from './glow.js';

const TAU = Math.PI * 2;
const RAD = Math.PI / 180;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * The latitude part of the spherical harmonic Y_l^m, with its normalization:
 * sqrt((2l+1)/(4π) · (l−m)!/(l+m)!) · P_l^m(cos θ), for m ≥ 0.
 */
export function legendre(l, m, theta) {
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

const SEQUIN_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;
uniform vec2 uOrder;    // m of each wave
uniform vec2 uTurn;     // how far each wave has traveled around the axis
uniform vec2 uShare;    // weight of each wave
uniform float uAmp;
uniform float uSize;    // radius of a sequin
uniform float uLoose;   // how unevenly the sequins are set
in vec2 aDisc;          // a point of the unit disc
in vec2 aSeat;          // (θ, φ) of the sequin on the sphere
in vec4 aWave;          // each wave's latitude profile and its slope: P1, P1', P2, P2'
in vec4 aChance;        // per-sequin chance: tint, finish, two small tilts
out vec3 vNormal;
out vec3 vAcross;
out vec3 vAlong;
out vec3 vEye;
out vec2 vDisc;
out vec3 vChance;       // tint, finish, height of the wave here (−1 to 1)

void main() {
  float st = sin(aSeat.x), ct = cos(aSeat.x), sp = sin(aSeat.y), cp = cos(aSeat.y);
  vec3 out3 = vec3(st * cp, ct, st * sp);          // the pole is up
  vec3 south = vec3(ct * cp, -st, ct * sp);        // direction of growing θ
  vec3 east = vec3(-sp, 0.0, cp);                  // direction of growing φ

  vec2 phase = uOrder * aSeat.y + uTurn;
  vec2 c = cos(phase), s = sin(phase);
  float wave = uShare.x * aWave.x * c.x + uShare.y * aWave.z * c.y;
  float slopeSouth = uShare.x * aWave.y * c.x + uShare.y * aWave.w * c.y;
  float slopeEast = -(uShare.x * uOrder.x * aWave.x * s.x + uShare.y * uOrder.y * aWave.z * s.y) / max(st, 1e-3);

  float lift = 1.0 + uAmp * wave;
  vec3 normal = normalize(out3 * lift - uAmp * (slopeSouth * south + slopeEast * east)
    + uLoose * (aChance.z * south + aChance.w * east));
  vec3 across = normalize(south - normal * dot(south, normal));
  vec3 along = cross(normal, across);
  vec3 place = out3 * lift + uSize * (aDisc.x * across + aDisc.y * along);

  vec4 mv = modelViewMatrix * vec4(place, 1.0);
  gl_Position = projectionMatrix * mv;
  vNormal = normalMatrix * normal;
  vAcross = normalMatrix * across;
  vAlong = normalMatrix * along;
  vEye = -mv.xyz;
  vDisc = aDisc;
  vChance = vec3(aChance.x, aChance.y, clamp(wave, -1.0, 1.0));
}`;

const SEQUIN_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uDome;    // how rounded each sequin is
uniform float uRough;
uniform float uTone;    // how much the crests and troughs differ in color
uniform float uLamps;
uniform float uRoom;
uniform vec3 uLampDir[4];
uniform vec3 uLampColor[4];
in vec3 vNormal;
in vec3 vAcross;
in vec3 vAlong;
in vec3 vEye;
in vec2 vDisc;
in vec3 vChance;
out vec4 outColor;

// What a sequin sees reflected: a wide soft light overhead, a warm glow low behind, and a dark floor.
vec3 room(vec3 r) {
  float top = exp(4.0 * (dot(r, normalize(vec3(0.15, 0.9, 0.42))) - 1.0));
  float back = exp(7.0 * (dot(r, normalize(vec3(-0.75, 0.05, -0.65))) - 1.0));
  float side = exp(10.0 * (dot(r, normalize(vec3(0.95, -0.2, 0.25))) - 1.0));
  return vec3(1.0, 0.93, 0.82) * 0.62 * top + vec3(1.0, 0.7, 0.42) * 0.5 * back + vec3(0.85, 0.9, 1.0) * 0.24 * side + vec3(0.03, 0.022, 0.012);
}

void main() {
  float r2 = dot(vDisc, vDisc);
  vec3 n = normalize(vNormal + uDome * (vDisc.x * vAcross + vDisc.y * vAlong));
  vec3 v = normalize(vEye);
  if (dot(n, v) < 0.0) n = reflect(n, v);          // a grazing sequin still shows its face
  vec3 r = reflect(-v, n);

  // Yellow gold on the crests, a redder antique gold in the troughs, and a little chance in each.
  vec3 crest = vec3(1.0, 0.76, 0.3), trough = vec3(0.95, 0.47, 0.17);
  vec3 metal = mix(crest, trough, clamp(0.5 - 0.5 * vChance.z * uTone * 1.6 + 0.5 * (vChance.x - 0.5), 0.0, 1.0));
  float rough = clamp(uRough * (0.7 + 0.6 * vChance.y), 0.04, 1.0);
  float a2 = rough * rough * rough * rough;

  vec3 light = uRoom * room(r);
  for (int i = 0; i < 4; i++) {
    vec3 l = uLampDir[i];
    vec3 h = normalize(l + v);
    float nh = max(dot(n, h), 0.0), nl = max(dot(n, l), 0.0);
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float satin = pow(nh, 26.0) * 0.55;            // a wide soft sheen under the sharp flash
    light += uLamps * uLampColor[i] * (a2 / (3.14159265 * d * d) + satin) * nl * 0.25;
  }
  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 color = mix(metal, vec3(1.0), fresnel) * light;
  color *= 1.0 - 0.45 * smoothstep(0.62, 1.0, r2);               // a darker rim gives each sequin an edge
  // Troughs sit in shade, and light that reaches them has bounced off gold on the way in.
  float shade = uTone * (1.0 - smoothstep(-1.0, 0.3, vChance.z));
  color *= mix(vec3(1.0), 0.75 * metal, shade);
  outColor = vec4(color, 1.0);
}`;

export const DEFAULTS = {
  first: [18, 12], // degree l and order m of the first wave
  second: [18, 9],
  mix: 0.5, // share of the second wave
  amp: 0.06, // height of the waves, as a share of the sphere's radius
  sequins: 16000,
  dome: 0.1,
  rough: 0.17,
  tone: 0.6,
  loose: 0.08,
  exposure: 1.0,
  glow: 0.8,
};

const SIDES = 14;

export class Heliophase {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{params?: object, motion?: object, onChange?: Function}} options
   */
  constructor(canvas, { params = {}, motion = {}, onChange = null } = {}) {
    this.canvas = canvas;
    this.params = { ...DEFAULTS, ...params };
    this.motion = { playing: true, drift1: 9, drift2: -6, sway: 0.25, swaySpeed: 0.03, orbit: 4, ...motion };
    this.onChange = onChange;
    this.turn = [0, 0];
    this.clock = 0;
    this.insets = [0, 0];
    this.dirty = true;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 1);
    this.glow = new Glow(this.renderer, { levels: 5, samples: 4, depth: true });

    this.camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
    this.camera.position.set(1.6, 1.5, 5.2);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.6;
    this.controls.maxDistance = 20;
    // The controls move the view from inside their own event handlers, so ask for a redraw whenever they do.
    this.controls.addEventListener('change', () => { this.dirty = true; });

    this.uniforms = {
      uOrder: { value: new THREE.Vector2() }, uTurn: { value: new THREE.Vector2() }, uShare: { value: new THREE.Vector2(1, 0) },
      uAmp: { value: 0.05 }, uSize: { value: 0.01 }, uLoose: { value: 0.05 },
      uDome: { value: 0.4 }, uRough: { value: 0.26 }, uTone: { value: 0.6 }, uLamps: { value: 3.4 }, uRoom: { value: 0.8 },
      // Lamps stay with the viewer, so the glints sweep across the sphere as it turns.
      uLampDir: { value: [[-0.5, 0.62, 0.6], [0.72, 0.3, 0.62], [0.1, -0.55, 0.82], [-0.86, -0.1, -0.5]].map((d) => new THREE.Vector3(...d).normalize()) },
      uLampColor: { value: [[1.0, 0.94, 0.84, 1.0], [0.85, 0.9, 1.0, 0.45], [1.0, 0.8, 0.6, 0.22], [1.0, 0.85, 0.7, 0.6]].map(([r, g, b, k]) => new THREE.Vector3(r * k, g * k, b * k)) },
    };
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SEQUIN_VERTEX, fragmentShader: SEQUIN_FRAGMENT, uniforms: this.uniforms,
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

  /** Lay out the sequins and tabulate both waves on them. */
  rebuild() {
    const p = this.params;
    for (const wave of [p.first, p.second]) {
      wave[0] = Math.max(0, Math.min(40, Math.round(wave[0])));
      wave[1] = Math.max(-wave[0], Math.min(wave[0], Math.round(wave[1])));
    }
    const n = Math.round(p.sequins);
    if (!this.mesh || this.count !== n) {
      this.count = n;
      const disc = new Float32Array((SIDES + 1) * 2), index = new Uint16Array(SIDES * 3);
      for (let k = 0; k < SIDES; k++) {
        disc[2 * (k + 1)] = Math.cos((TAU * k) / SIDES);
        disc[2 * (k + 1) + 1] = Math.sin((TAU * k) / SIDES);
        index.set([0, k + 1, ((k + 1) % SIDES) + 1], k * 3);
      }
      const seat = new Float32Array(n * 2), chance = new Float32Array(n * 4);
      let seed = 20261211;
      const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
      for (let i = 0; i < n; i++) {
        seat[2 * i] = Math.acos(1 - (2 * (i + 0.5)) / n);
        seat[2 * i + 1] = (i * GOLDEN_ANGLE) % TAU;
        chance.set([random(), random(), random() * 2 - 1, random() * 2 - 1], i * 4);
      }
      this.seat = seat;
      this.wave = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('aDisc', new THREE.BufferAttribute(disc, 2));
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.5);
      geometry.setIndex(new THREE.BufferAttribute(index, 1));
      geometry.setAttribute('aSeat', new THREE.InstancedBufferAttribute(seat, 2));
      geometry.setAttribute('aChance', new THREE.InstancedBufferAttribute(chance, 4));
      geometry.setAttribute('aWave', this.wave);
      geometry.instanceCount = n;
      if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
      this.mesh = new THREE.Mesh(geometry, this.material);
      this.mesh.frustumCulled = false;
      this.scene.add(this.mesh);
      this.uniforms.uSize.value = 1.62 / Math.sqrt(n); // sequins nearly touch their neighbors
    }

    // Each wave is scaled so its tallest crest has height one.
    const out = this.wave.array, h = 1e-3;
    [p.first, p.second].forEach(([l, m], w) => {
      const order = Math.abs(m);
      let peak = 1e-9;
      for (let i = 0; i < n; i++) {
        const theta = this.seat[2 * i];
        const value = legendre(l, order, theta);
        out[4 * i + 2 * w] = value;
        out[4 * i + 2 * w + 1] = (legendre(l, order, theta + h) - legendre(l, order, theta - h)) / (2 * h);
        peak = Math.max(peak, Math.abs(value));
      }
      for (let i = 0; i < n; i++) {
        out[4 * i + 2 * w] /= peak;
        out[4 * i + 2 * w + 1] /= peak;
      }
    });
    this.wave.needsUpdate = true;
    this.uniforms.uOrder.value.set(p.first[1], p.second[1]);
    this.key = JSON.stringify([p.first, p.second, n]);
    this.dirty = true;
  }

  set(patch) {
    Object.assign(this.params, patch);
    const p = this.params;
    if (JSON.stringify([p.first, p.second, Math.round(p.sequins)]) !== this.key) this.rebuild();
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
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, -(this.insets[0] - this.insets[1]) / 2, 0, w, h);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Set the eye's distance so the sphere fills the free area. */
  frame() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const free = Math.max(120, w - this.insets[0] - this.insets[1]);
    const half = Math.tan((this.camera.fov * RAD) / 2);
    this.camera.position.setLength(1.16 / (half * Math.min(1, free / h)));
    this.controls.update();
    this.dirty = true;
  }

  /** Move everything forward by dt seconds. */
  advance(dt) {
    const m = this.motion, p = this.params;
    this.clock += dt;
    // A wave of order m that travels around the axis at a given rate turns its phase m times as fast.
    this.turn[0] = (this.turn[0] - p.first[1] * m.drift1 * RAD * dt) % TAU;
    this.turn[1] = (this.turn[1] - p.second[1] * m.drift2 * RAD * dt) % TAU;
    this.dirty = true;
  }

  loop(now) {
    this.pending = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (document.hidden) return;
    const playing = this.motion.playing;
    this.controls.autoRotate = playing && this.motion.orbit !== 0;
    this.controls.autoRotateSpeed = this.motion.orbit / 6;
    if (playing) this.advance(dt);
    const moved = this.controls.update(dt);
    if (!this.dirty && !moved) return;
    this.render();
  }

  render() {
    const p = this.params, m = this.motion, u = this.uniforms;
    const mix = Math.min(1, Math.max(0, p.mix + m.sway * Math.sin(TAU * m.swaySpeed * this.clock)));
    u.uShare.value.set(Math.cos((mix * Math.PI) / 2), Math.sin((mix * Math.PI) / 2));
    u.uTurn.value.set(this.turn[0], this.turn[1]);
    u.uAmp.value = p.amp;
    u.uDome.value = p.dome;
    u.uRough.value = p.rough;
    u.uTone.value = p.tone;
    u.uLoose.value = p.loose;
    this.renderer.setRenderTarget(this.glow.scene);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.glow.render({ exposure: p.exposure, glow: p.glow, vignette: 0.5, tint: [1.0, 0.86, 0.62] });
    this.dirty = false;
  }

  /** Draw one finished frame, for saving. */
  still() {
    this.render();
  }
}
