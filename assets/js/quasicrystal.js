// Quasicrystal: an icosahedral quasicrystal cut from a six-dimensional lattice,
// drawn as points of light, with the diffraction pattern along the line of sight.
// The geometry lives in quasilattice.js; this file draws it.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Glow } from './glow.js';
import { FACES, AXES, enumerate, bonds, peaks } from './quasilattice.js';

const TAU = Math.PI * 2;
const RAD = Math.PI / 180;
const MARGIN = 0.45; // how far the slice may slide before points run out
const SOFT = 0.03; // points fade over this distance at the window's edge

// Shared by points and bonds: is this lattice point inside the sliding window, and how deep in the cloud is it?
const WINDOW_GLSL = /* glsl */ `
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 uNormal[15];
uniform float uHalf[15];
uniform vec3 uShift;     // how far the slice has slid across the hidden dimensions
uniform float uSoft;
uniform float uDepth;    // distance from the eye to the center
uniform float uRadius;
uniform float uSlab;     // half-thickness of the slab on show; zero shows everything
float inside(vec3 x) {
  float least = 1e9;
  for (int i = 0; i < 15; i++) least = min(least, uHalf[i] - abs(dot(x, uNormal[i])));
  return least;
}
float seen(vec4 mv) {
  float depth = -mv.z - uDepth;
  float slab = uSlab > 0.0 ? 1.0 - smoothstep(0.75 * uSlab, uSlab, abs(depth)) : 1.0;
  float haze = uSlab > 0.0 ? 1.0 : mix(1.0, 0.28, clamp(0.5 + 0.5 * depth / uRadius, 0.0, 1.0));
  return slab * haze;
}`;

const POINT_VERTEX = /* glsl */ `
precision highp float;
${WINDOW_GLSL}
uniform float uPixels;   // device pixels per unit of length
uniform float uSize;
in vec3 position;
in vec3 aPerp;
out float vLight;
out float vCore;
void main() {
  float deep = inside(aPerp - uShift);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float light = smoothstep(-uSoft, uSoft, deep) * seen(mv);
  if (light < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
  vCore = clamp(deep / 1.376, 0.0, 1.0);
  vLight = light;
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.6, uPixels * uSize * (0.72 + 0.6 * vCore));
}`;

const POINT_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uGain;
in float vLight;
in float vCore;
out vec4 outColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float falloff = (1.0 - r2) * (1.0 - r2);
  // Points deep inside the window are steadier, and are drawn paler and a little larger.
  vec3 tint = mix(vec3(1.0, 0.55, 0.14), vec3(1.0, 0.86, 0.5), vCore);
  outColor = vec4(tint * (uGain * vLight * falloff), 1.0);
}`;

const BOND_VERTEX = /* glsl */ `
precision highp float;
${WINDOW_GLSL}
in vec3 position;
in vec3 aPerp;
in vec3 aMate;           // the other end's position across the slice
out float vLight;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float both = min(smoothstep(-uSoft, uSoft, inside(aPerp - uShift)), smoothstep(-uSoft, uSoft, inside(aMate - uShift)));
  vLight = both * seen(mv);
  gl_Position = projectionMatrix * mv;
}`;

const BOND_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uGain;
in float vLight;
out vec4 outColor;
void main() {
  outColor = vec4(vec3(1.0, 0.62, 0.2) * (uGain * vLight), 1.0);
}`;

export const DEFAULTS = {
  radius: 11,
  size: 1.35, // size of a point
  bonds: 0, // brightness of the edges between neighbors
  slab: 0, // thickness of the slab on show; zero shows the whole ball
  phason: 0, // how far the slice is slid by hand
  exposure: 1,
  glow: 0.9,
};

const FOLD_NAMES = { 5: 'fivefold', 3: 'threefold', 2: 'twofold' };

export class Quasicrystal {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{params?: object, motion?: object, pattern?: HTMLCanvasElement, onChange?: Function, onView?: Function}} options
   *   pattern is a small canvas for the diffraction pattern; onView(fold) reports when the view lines up with an axis.
   */
  constructor(canvas, { params = {}, motion = {}, pattern = null, onChange = null, onView = null } = {}) {
    this.canvas = canvas;
    this.params = { ...DEFAULTS, ...params };
    this.motion = { playing: true, speed: 9, hold: 2.5, drift: 0, driftSpeed: 0.03, ...motion };
    this.onChange = onChange;
    this.onView = onView;
    this.pattern = pattern;
    this.insets = [0, 0];
    this.clock = 0;
    this.holding = this.motion.hold; // the page opens resting on a fivefold axis
    this.leg = 0; // where the tour is in its round of fivefold, threefold, twofold
    this.idle = 0;
    this.grabbed = false;
    this.flight = null;
    this.pin = new THREE.Vector3(1.618034, 0, 1).normalize(); // the axis the view is resting on, if any
    this.fold = 0;
    this.dirty = true;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 1);
    this.glow = new Glow(this.renderer, { levels: 5 });

    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400);
    this.camera.position.set(1.618034, 0, 1).setLength(100);
    this.fit = 1; // the zoom at which the whole ball fills the view
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.zoomToCursor = true; // zooming keeps the point under the cursor where it is
    this.controls.zoomSpeed = 1.3;
    // The controls move the view from inside their own event handlers, so ask for a redraw whenever they do.
    this.controls.addEventListener('change', () => { this.dirty = true; });
    // Taking hold of the picture stops the tour. Zooming stops it too, and keeps the view on its axis.
    canvas.addEventListener('pointerdown', () => { this.flight = null; this.holding = 0; this.pin = null; this.grabbed = true; });
    const release = () => { if (this.grabbed) { this.grabbed = false; this.idle = 4; } };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('wheel', () => { this.flight = null; this.idle = Math.max(this.idle, 1.5); }, { passive: true });

    this.uniforms = {
      uNormal: { value: FACES.map((f) => new THREE.Vector3(...f.normal)) }, uHalf: { value: FACES.map((f) => f.half) },
      uShift: { value: new THREE.Vector3() }, uSoft: { value: SOFT }, uDepth: { value: 100 }, uRadius: { value: 13 }, uSlab: { value: 0 },
    };
    const additive = {
      glslVersion: THREE.GLSL3, transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    };
    this.pointMaterial = new THREE.RawShaderMaterial({
      ...additive, vertexShader: POINT_VERTEX, fragmentShader: POINT_FRAGMENT,
      uniforms: { ...this.uniforms, uPixels: { value: 20 }, uSize: { value: 0.17 }, uGain: { value: 1 } },
    });
    this.bondMaterial = new THREE.RawShaderMaterial({
      ...additive, vertexShader: BOND_VERTEX, fragmentShader: BOND_FRAGMENT, uniforms: { ...this.uniforms, uGain: { value: 0.1 } },
    });
    this.scene = new THREE.Scene();
    this.points = null;
    this.lines = null;
    this.spots = peaks(15.5, 0.0025);
    this.build();

    this.resize = this.resize.bind(this);
    this.loop = this.loop.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    this.resize();
    this.frame();
    this.last = performance.now();
    this.pending = requestAnimationFrame(this.loop);
  }

  /** Find the points for the current radius. */
  build() {
    const radius = Math.max(4, Math.min(20, this.params.radius));
    this.lattice = enumerate(radius, MARGIN + SOFT);
    this.builtRadius = radius;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.lattice.par, 3));
    geometry.setAttribute('aPerp', new THREE.BufferAttribute(this.lattice.perp, 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius);
    if (this.points) { this.scene.remove(this.points); this.points.geometry.dispose(); }
    this.points = new THREE.Points(geometry, this.pointMaterial);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    if (this.lines) { this.scene.remove(this.lines); this.lines.geometry.dispose(); this.lines = null; }
    this.uniforms.uRadius.value = radius;
    this.dirty = true;
  }

  /** Bonds are many, so they are built the first time they are asked for. */
  buildBonds() {
    const set = this.lattice, pairs = bonds(set);
    const n = pairs.length;
    const position = new Float32Array(n * 3), perp = new Float32Array(n * 3), mate = new Float32Array(n * 3);
    for (let e = 0; e < n; e += 2) {
      for (let end = 0; end < 2; end++) {
        const self = pairs[e + end], other = pairs[e + 1 - end], at = (e + end) * 3;
        for (let c = 0; c < 3; c++) {
          position[at + c] = set.par[3 * self + c];
          perp[at + c] = set.perp[3 * self + c];
          mate[at + c] = set.perp[3 * other + c];
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('aPerp', new THREE.BufferAttribute(perp, 3));
    geometry.setAttribute('aMate', new THREE.BufferAttribute(mate, 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), this.builtRadius);
    this.lines = new THREE.LineSegments(geometry, this.bondMaterial);
    this.lines.frustumCulled = false;
    this.scene.add(this.lines);
  }

  /** How many points are on show right now. */
  get count() {
    const s = this.uniforms.uShift.value, set = this.lattice;
    let n = 0;
    for (let i = 0; i < set.count; i++) {
      let least = Infinity;
      const x = set.perp[3 * i] - s.x, y = set.perp[3 * i + 1] - s.y, z = set.perp[3 * i + 2] - s.z;
      for (const { normal, half } of FACES) least = Math.min(least, half - Math.abs(x * normal[0] + y * normal[1] + z * normal[2]));
      if (least > 0) n++;
    }
    return n;
  }

  set(patch) {
    Object.assign(this.params, patch);
    if (Math.max(4, Math.min(20, this.params.radius)) !== this.builtRadius) { this.build(); this.frame(); }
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
    this.ratio = ratio;
    this.camera.left = -w / h;
    this.camera.right = w / h;
    this.camera.setViewOffset(w, h, -(this.insets[0] - this.insets[1]) / 2, 0, w, h);
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** Center the ball and set the zoom so it fills the free area. */
  frame() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const free = Math.max(120, w - this.insets[0] - this.insets[1]);
    this.fit = Math.min(1, free / h) / (this.builtRadius * 1.07);
    this.camera.position.copy(this.eye()).setLength(100);
    this.controls.target.set(0, 0, 0);
    this.controls.minZoom = this.fit * 0.5;
    this.controls.maxZoom = this.fit * 40;
    this.camera.zoom = this.fit;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** The unit vector from the point the view turns about to the eye. */
  eye() {
    return this.camera.position.clone().sub(this.controls.target).normalize();
  }

  /** Has the visitor zoomed in past the whole-ball view? The tour waits while they have. */
  get close() {
    return this.camera.zoom > this.fit * 1.2;
  }

  /** The axis of symmetry nearest the line of sight, and the angle to it in degrees. */
  nearest(fold = 0) {
    const eye = this.eye();
    let best = null, most = -1;
    for (const line of AXES) {
      if (fold && line.fold !== fold) continue;
      if (fold && Math.abs(line.axis[1]) > 0.999) continue; // straight up is a view the camera cannot hold
      const d = eye.x * line.axis[0] + eye.y * line.axis[1] + eye.z * line.axis[2];
      if (Math.abs(d) > most) { most = Math.abs(d); best = { fold: line.fold, axis: line.axis.map((x) => x * Math.sign(d || 1)) }; }
    }
    return { ...best, angle: Math.acos(Math.min(1, most)) / RAD };
  }

  /** Swing the view to the nearest axis of the given kind and rest there. */
  lookDown(fold) {
    const target = this.nearest(fold);
    this.fly(new THREE.Vector3(...target.axis), 1.4, false);
    this.motion.playing = false;
  }

  fly(to, seconds, touring) {
    this.flight = { from: this.eye(), to, t: 0, seconds: Math.max(0.3, seconds), touring };
    this.holding = 0;
    this.pin = null;
    this.dirty = true;
  }

  /**
   * The next stop on the tour: an axis of the next kind, a fair swing away. The way
   * there crosses ordinary directions, so the points scatter before they gather again.
   */
  nextStop() {
    const from = this.eye();
    this.leg = (this.leg + 1) % 3;
    const fold = [5, 3, 2][this.leg];
    const open = [], mirrored = [];
    for (const line of AXES) {
      if (line.fold !== fold) continue;
      for (const sign of [1, -1]) {
        const to = new THREE.Vector3(...line.axis).multiplyScalar(sign);
        const angle = from.angleTo(to) / RAD;
        if (angle < 35 || angle > 115 || Math.abs(to.y) > 0.85) continue;
        let steep = 0; // looking straight up or down would spin the view, so stay clear of it on the way
        for (let t = 0.1; t < 1; t += 0.1) steep = Math.max(steep, Math.abs(from.clone().lerp(to, t).normalize().y));
        if (steep > 0.9) continue;
        // A path inside a mirror plane keeps whole sheets of points edge-on. Prefer the paths that leave them.
        const across = new THREE.Vector3().crossVectors(from, to).normalize();
        const inMirror = AXES.some((a) => a.fold === 2 && Math.abs(across.x * a.axis[0] + across.y * a.axis[1] + across.z * a.axis[2]) > 0.995);
        (inMirror ? mirrored : open).push({ to, angle });
      }
    }
    const options = open.length ? open : mirrored;
    return options.length ? options[Math.floor(Math.random() * options.length)] : null;
  }

  advance(dt) {
    const m = this.motion, target = this.controls.target, distance = this.camera.position.distanceTo(target);
    if (m.playing) {
      this.clock += dt;
      if (m.drift > 0) this.dirty = true;
    }
    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt / f.seconds);
      const angle = f.from.angleTo(f.to), s = f.t * f.t * (3 - 2 * f.t);
      const k = Math.sin(angle) || 1;
      const a = angle < 1e-4 ? 1 - s : Math.sin((1 - s) * angle) / k, b = angle < 1e-4 ? s : Math.sin(s * angle) / k;
      this.camera.position.copy(f.from).multiplyScalar(a).addScaledVector(f.to, b).setLength(distance).add(target);
      if (f.t >= 1) {
        this.pin = f.to.clone(); // rest exactly on the axis
        if (f.touring) this.holding = Math.max(0.01, m.hold);
        this.flight = null;
      }
      this.dirty = true;
      return;
    }
    if (this.grabbed) return;
    if (this.idle > 0) { this.idle -= dt; return; } // a moment of quiet after the visitor lets go
    if (this.close) return; // zoomed in, the view stays where the visitor put it
    if (target.lengthSq() > 1e-8) {
      // Back at the whole-ball view, ease the ball to the middle again.
      const before = target.clone();
      target.multiplyScalar(Math.exp(-dt * 5));
      if (target.lengthSq() < 1e-8) target.set(0, 0, 0);
      this.camera.position.add(target).sub(before);
      this.dirty = true;
      return;
    }
    if (!m.playing) return;
    if (this.holding > 0) { this.holding -= dt; return; }
    if (m.speed > 0) {
      const stop = this.nextStop();
      if (stop) this.fly(stop.to, stop.angle / m.speed, true);
    }
  }

  loop(now) {
    this.pending = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (document.hidden) return;
    this.advance(dt);
    const moved = this.controls.update(dt);
    if (this.pin) {
      // The controls ease to a stop, which would carry the view a little off the axis.
      const target = this.controls.target;
      this.camera.position.copy(this.pin).setLength(this.camera.position.distanceTo(target)).add(target);
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
    }
    if (!this.dirty && !moved) return;
    this.render();
  }

  render() {
    const p = this.params, m = this.motion, u = this.uniforms;
    // The slice slides along a fixed direction by hand, and wanders around it when drift is on.
    const f = TAU * m.driftSpeed * this.clock, d = m.drift;
    u.uShift.value.set(
      0.37 * p.phason + d * 0.58 * Math.sin(f),
      0.61 * p.phason + d * 0.58 * Math.sin(1.31 * f + 1.1),
      0.7 * p.phason + d * 0.58 * Math.sin(0.77 * f + 2.3),
    );
    u.uDepth.value = this.camera.position.dot(this.eye()); // how far the ball's center is from the eye
    u.uSlab.value = p.slab / 2;
    // Points grow a little slower than the picture, so a close view stays crisp.
    const closer = this.camera.zoom / this.fit;
    const pixels = ((this.canvas.clientHeight * this.ratio * this.fit) / 2) * closer ** 0.8;
    this.controls.rotateSpeed = Math.min(1, Math.max(0.15, closer ** -0.7));
    const points = this.pointMaterial.uniforms;
    points.uPixels.value = pixels;
    points.uSize.value = 0.17 * p.size;
    // A thin slab holds few points, so each one is given more light.
    const thin = p.slab > 0 ? Math.min(6, Math.sqrt((2 * this.builtRadius) / p.slab)) : 1;
    points.uGain.value = 0.55 * thin;
    if (p.bonds > 0 && !this.lines) this.buildBonds();
    if (this.lines) {
      this.lines.visible = p.bonds > 0;
      this.bondMaterial.uniforms.uGain.value = 0.06 * p.bonds * thin ** 1.6;
    }
    this.renderer.setRenderTarget(this.glow.scene);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.glow.render({ exposure: p.exposure, glow: p.glow, vignette: 0.35, tint: [1.0, 0.82, 0.55] });
    this.dirty = false;

    const view = this.nearest();
    const fold = view.angle < 0.35 ? view.fold : 0;
    if (fold !== this.fold) { this.fold = fold; this.onView?.(fold, FOLD_NAMES[fold]); }
    if (this.pattern) this.drawPattern();
  }

  still() {
    this.render();
  }

  /** The diffraction pattern a beam along the line of sight would make. */
  drawPattern() {
    const canvas = this.pattern, ctx = this.patternContext || (this.patternContext = canvas.getContext('2d'));
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.round(canvas.clientWidth * ratio);
    if (!size) return;
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'lighter';
    const e = this.camera.matrixWorld.elements; // columns: right, up, toward the eye
    const scale = (size * 0.47) / 15.5, half = size / 2, spots = this.spots;
    const LEVELS = 6, groups = Array.from({ length: LEVELS }, () => []);
    for (let i = 0; i < spots.length; i += 4) {
      const kx = spots[i], ky = spots[i + 1], kz = spots[i + 2];
      const along = kx * e[8] + ky * e[9] + kz * e[10];
      if (Math.abs(along) > 0.5) continue; // only peaks near the plane across the beam light up
      const light = Math.sqrt(spots[i + 3]) * Math.exp(-(along * along) / 0.035);
      if (light < 0.03) continue;
      groups[Math.min(LEVELS - 1, Math.floor(light * LEVELS))].push(
        half + (kx * e[0] + ky * e[1] + kz * e[2]) * scale, half - (kx * e[4] + ky * e[5] + kz * e[6]) * scale,
      );
    }
    for (let level = 0; level < LEVELS; level++) {
      const t = (level + 0.5) / LEVELS, list = groups[level];
      for (const [radius, alpha] of [[(1.1 + 3.4 * t) * ratio, 0.2 * t], [(0.6 + 1.5 * t) * ratio, 0.35 + 0.65 * t]]) {
        ctx.fillStyle = `rgba(255, ${Math.round(200 + 40 * t)}, ${Math.round(120 + 90 * t)}, ${alpha})`;
        ctx.beginPath();
        for (let k = 0; k < list.length; k += 2) {
          ctx.moveTo(list[k] + radius, list[k + 1]);
          ctx.arc(list[k], list[k + 1], radius, 0, TAU);
        }
        ctx.fill();
      }
    }
  }
}
