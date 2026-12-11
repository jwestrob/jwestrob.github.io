// Icosahedral Julia kaleidoscope: a quaternion Julia set, cut to three
// dimensions, folded by the mirrors of the icosahedron, and lit as gold.
//
// The page (quaternion_julia.html) owns the controls. This module owns the
// mathematics, the picture, and the map from a sequence to a shape.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const DEFAULTS = {
  c: [0.2, 0.0, 0.0, 0.0], // three imaginary parts, then the real part
  slice: 0.1,              // the fixed fourth coordinate of the cut
  twist: 0.0,              // turn in the z–w plane before each squaring, in turns
  fold: 0.85,              // 0 leaves the set alone, 1 gives full icosahedral symmetry
  shift: [0.0, 0.0, 0.0],  // moves the set inside the mirrors
  iters: 18,
  rough: 0.28,
  exposure: 1.0,
  glow: 0.5,
};

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRACTAL = /* glsl */ `
  precision highp float;
  precision highp int;
  varying vec2 vUv;

  uniform vec2  uRes;
  uniform vec3  uCamPos, uCamDir, uCamRight, uCamUp;
  uniform vec2  uTanFov;
  uniform vec2  uJitter;      // subpixel offset, in pixels
  uniform vec2  uCenter;      // where on screen the camera looks, off center
  uniform sampler2D uPrev;    // the picture so far
  uniform float uBlend;       // weight of this frame against the picture so far

  uniform vec4  uC;
  uniform float uSlice;
  uniform float uTwist;       // radians
  uniform float uFold;
  uniform vec3  uShift;
  uniform int   uIters;
  uniform float uBound;       // radius of a sphere that holds the whole surface

  uniform float uRough;
  uniform float uGlow;
  uniform int   uSteps;
  uniform int   uQuality;     // 0 moving, 1 at rest

  const float PI = 3.141592653589793;
  const float FAR = 60.0;

  // Mirrors of the icosahedron. Five rounds of reflection carry any point
  // into one of the 120 identical wedges the mirrors cut space into.
  const vec3 MIRROR = vec3(-0.5, -0.8090169943749475, 0.3090169943749474);
  vec3 foldIcosahedral(vec3 p) {
    for (int i = 0; i < 5; i++) {
      p.xy = abs(p.xy);
      p -= 2.0 * min(0.0, dot(p, MIRROR)) * MIRROR;
    }
    return p;
  }

  // Distance estimate to the surface, and (in gTrap) how near the orbit
  // came to the real axis, which later varies the finish of the metal.
  float gTrap;
  float distanceEstimate(vec3 p) {
    vec3 q = mix(p, foldIcosahedral(p), uFold) - uShift;
    vec4 z = vec4(q, uSlice);
    float ct = cos(uTwist), st = sin(uTwist);
    float dz = 1.0;
    float r2 = dot(z, z);
    float trap = 1e9;
    for (int i = 0; i < 40; i++) {
      if (i >= uIters) break;
      z.zw = vec2(ct * z.z - st * z.w, st * z.z + ct * z.w);
      dz *= 2.0 * sqrt(r2);
      // Quaternion square, plus c. xyz are the imaginary parts, w the real part.
      z = vec4(2.0 * z.w * z.xyz, z.w * z.w - dot(z.xyz, z.xyz)) + uC;
      r2 = dot(z, z);
      trap = min(trap, length(z.xyz));
      if (r2 > 1e4) break;
    }
    gTrap = trap;
    if (r2 < 4.0) return 0.0; // the orbit stayed bounded: inside the set
    float r = sqrt(r2);
    return 0.5 * r * log(r) / dz;
  }

  vec3 surfaceNormal(vec3 p, float h, vec3 fallback) {
    const vec2 k = vec2(1.0, -1.0);
    // Widen the probe until it finds a slope.
    for (int attempt = 0; attempt < 3; attempt++) {
      vec3 g =
        k.xyy * distanceEstimate(p + k.xyy * h) +
        k.yyx * distanceEstimate(p + k.yyx * h) +
        k.yxy * distanceEstimate(p + k.yxy * h) +
        k.xxx * distanceEstimate(p + k.xxx * h);
      float len = length(g);
      if (len > 1e-10) return g / len;
      h *= 4.0;
    }
    return fallback;
  }

  // Sphere tracing inside the bounding sphere. Returns the hit distance, or
  // -1.0; nearest holds the closest pass to the surface in units of the
  // pixel footprint there, for the halo.
  float march(vec3 ro, vec3 rd, float pixel, int steps, out float nearest, out float cost) {
    nearest = 1e9;
    cost = 0.0;
    float b = dot(ro, rd);
    float disc = b * b - dot(ro, ro) + uBound * uBound;
    if (disc < 0.0) return -1.0;
    float root = sqrt(disc);
    float t = max(0.0, -b - root);
    float tEnd = min(FAR, -b + root);
    float outside = t; // the last place on the ray known to be outside the set
    for (int i = 0; i < 400; i++) {
      if (i >= steps) break;
      float d = distanceEstimate(ro + rd * t);
      float eps = max(2.5e-4, pixel * t);
      nearest = min(nearest, d / eps);
      cost = float(i);
      if (d < eps) {
        if (d <= 0.0) {
          // The step went through the wall. Halve the gap until the ray
          // stands just outside it, where the surface can be shaded.
          float inside = t;
          for (int k = 0; k < 8; k++) {
            float mid = 0.5 * (outside + inside);
            if (distanceEstimate(ro + rd * mid) > 0.0) outside = mid; else inside = mid;
          }
          t = outside;
        }
        return t;
      }
      outside = t;
      // The estimate can overshoot thin shells, so take less than a full step.
      t += d * (uQuality > 0 ? 0.66 : 0.82);
      if (t > tEnd) break;
    }
    return -1.0;
  }

  // A dark studio: a warm key, a cooler fill, a rim from behind, and a floor
  // of faint ambient light. Rougher metal sees each lamp wider and dimmer.
  float lamp(vec3 d, vec3 toward, float sharp) {
    return exp(sharp * (dot(d, toward) - 1.0));
  }
  vec3 studio(vec3 d, float rough) {
    float sharp = mix(90.0, 2.6, pow(rough, 0.55));
    float gain = mix(1.05, 0.40, rough);
    vec3 light =
      vec3(1.00, 0.95, 0.86) * 5.4 * lamp(d, normalize(vec3(0.55, 0.72, 0.42)), sharp) +
      vec3(0.95, 0.88, 0.80) * 1.3 * lamp(d, normalize(vec3(-0.80, 0.18, 0.30)), sharp * 0.45) +
      vec3(1.00, 0.84, 0.60) * 3.6 * lamp(d, normalize(vec3(-0.25, 0.30, -0.92)), sharp * 0.8) +
      vec3(1.00, 0.74, 0.46) * 0.6 * lamp(d, vec3(0.0, -1.0, 0.0), 2.5);
    vec3 ambient = vec3(1.0, 0.86, 0.70) * (0.018 + 0.045 * smoothstep(-0.3, 1.0, d.y));
    return light * gain + ambient;
  }

  // How open the surface is. Step out along the normal and compare the
  // distance estimate with the distance stepped. Over open ground this
  // estimate reads about half the true distance, so half counts as fully open.
  float openness(vec3 p, vec3 n, float scale) {
    float sum = 0.0;
    float total = 0.0;
    float weight = 1.0;
    for (int i = 1; i <= 5; i++) {
      float h = scale * float(i);
      sum += weight * clamp(distanceEstimate(p + n * h) / (0.5 * h), 0.0, 1.0);
      total += weight;
      weight *= 0.7;
    }
    return sum / total;
  }

  // What fraction of a short ray leaving the surface gets away clean.
  float clearance(vec3 p, vec3 dir, float start) {
    float t = start;
    float clear = 1.0;
    for (int i = 0; i < 28; i++) {
      float d = distanceEstimate(p + dir * t);
      clear = min(clear, 16.0 * d / t);
      if (d < 1e-4) return 0.0;
      t += clamp(d, 0.004, 0.25);
      if (t > 2.2) break;
    }
    return clamp(clear, 0.0, 1.0);
  }

  void main() {
    vec2 uv = (vUv * uRes + uJitter) / uRes * 2.0 - 1.0 - uCenter;
    vec3 ro = uCamPos;
    vec3 rd = normalize(uCamDir + uv.x * uCamRight * uTanFov.x + uv.y * uCamUp * uTanFov.y);
    float pixel = 1.1 * uTanFov.y / uRes.y;

    float nearest, cost;
    float t = march(ro, rd, pixel, uSteps, nearest, cost);
    vec3 col = vec3(0.0);

    if (t > 0.0) {
      vec3 p = ro + rd * t;
      float eps = max(2.5e-4, pixel * t);
      distanceEstimate(p);
      float trap = gTrap;
      vec3 v = -rd;
      vec3 n = surfaceNormal(p, eps * 0.75, v);
      if (dot(n, v) < 0.0) n = normalize(n - 1.2 * dot(n, v) * v);
      p += n * eps * 1.5;

      // Polished where the orbit hugged the real axis, satin elsewhere.
      float vein = smoothstep(0.05, 0.9, trap);
      float rough = clamp(uRough * mix(0.55, 1.35, vein), 0.03, 0.95);
      vec3 gold = mix(vec3(1.00, 0.775, 0.335), vec3(0.97, 0.585, 0.185), vein);

      // Squared, so pits and seams fall off into shadow.
      float open = openness(p, n, 0.02 + 0.012 * t);
      open *= open;
      float crease = 1.0 - smoothstep(0.25, 1.0, cost / float(uSteps));
      vec3 r = reflect(rd, n);
      // Moving, the openness stands in for the two traced rays.
      float clear = open;
      float lit = open;
      if (uQuality > 0) {
        clear = clearance(p, r, 0.012);
        lit = clearance(p, normalize(vec3(0.55, 0.72, 0.42)), 0.012);
      }
      clear *= mix(0.3, 1.0, open);

      float facing = max(dot(n, v), 0.0);
      vec3 fresnel = gold + (1.0 - gold) * pow(1.0 - facing, 5.0);
      vec3 mirror = fresnel * studio(r, rough) * clear;
      // A little light scattered from the key, so shadowed gold still has form.
      float wrap = max(0.0, 0.25 + 0.75 * dot(n, normalize(vec3(0.55, 0.72, 0.42))));
      vec3 body = gold * vec3(1.0, 0.86, 0.62) * (0.025 + 0.2 * wrap * lit) * open;
      col = (mirror + body) * mix(0.35, 1.0, crease);
      col *= exp(-0.035 * max(0.0, t - 2.0));
    } else {
      // A faint halo where the ray grazed the surface. It fades out before
      // the bounding sphere, so the sphere's edge never shows.
      float b = dot(ro, rd);
      float pass = sqrt(max(0.0, dot(ro, ro) - b * b));
      float graze = exp(-1.05 * sqrt(max(0.0, nearest - 1.0)));
      graze *= smoothstep(uBound, uBound * 0.62, pass);
      col = vec3(1.0, 0.70, 0.26) * 0.3 * uGlow * graze;
    }

    // Keep one bad pixel from poisoning the running average.
    if (!(dot(col, col) < 1e8)) col = vec3(0.0);
    if (uBlend < 1.0) col = mix(texture2D(uPrev, vUv).rgb, col, uBlend);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const DISPLAY = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uImage;
  uniform float uExposure;
  uniform float uSeed;

  // Filmic tone curve (Narkowicz's fit to ACES).
  vec3 filmic(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233)) + uSeed) * 43758.5453);
  }
  void main() {
    vec3 col = texture2D(uImage, vUv).rgb * uExposure;
    vec2 d = vUv * 2.0 - 1.0;
    col *= 1.0 - 0.16 * dot(d, d);
    col = filmic(col);
    // The tone curve grays the midtones a little; give the gold its color back.
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = max(vec3(0.0), mix(vec3(luma), col, 1.1));
    col = pow(col, vec3(1.0 / 2.2));
    col += (hash(gl_FragCoord.xy) - 0.5) / 255.0; // breaks up banding in the darks
    gl_FragColor = vec4(col, 1.0);
  }
`;

const UP = new THREE.Vector3(0, 1, 0);

// Low-discrepancy subpixel offsets for the at-rest refinement.
function halton(index, base) {
  let result = 0;
  let fraction = 1 / base;
  let i = index;
  while (i > 0) {
    result += fraction * (i % base);
    i = Math.floor(i / base);
    fraction /= base;
  }
  return result;
}

export class JuliaKaleidoscope {
  constructor(canvas, { params = {}, onStatus = () => {}, onChange = () => {} } = {}) {
    this.canvas = canvas;
    this.onStatus = onStatus;
    this.onChange = onChange;
    this.params = structuredClone(DEFAULTS);
    Object.assign(this.params, structuredClone(params));

    // Motion: each is a slow drift added to the base parameters.
    // Speeds are in cycles per second; the orbit is in degrees per second.
    this.motion = {
      playing: !matchMedia('(prefers-reduced-motion: reduce)').matches,
      sliceAmp: 0.03,
      sliceSpeed: 0.03,
      twistAmp: 0.012,
      twistSpeed: 0.021,
      loopScale: 0.0,
      loopSpeed: 0.02,
      orbit: 4,
    };
    this.clock = 0;
    this.insets = { left: 0, right: 0 }; // CSS pixels of the canvas covered by panels
    this.restSamples = 40;
    this.maxPixels = 3.2e6;
    this.scale = 0.6;      // moving-picture resolution, as a fraction of full
    this.sample = 0;
    this.band = 0;
    this.bands = 4;
    this.dirty = true;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1);
    renderer.autoClear = false;
    this.renderer = renderer;

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.01, 100);
    this.camera.position.set(0.9, 0.55, 4); // a three-quarter view, off the mirror planes
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.6;
    this.controls.maxDistance = 14;
    this.controls.addEventListener('change', () => this.invalidate());

    const targetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    };
    this.targets = [new THREE.WebGLRenderTarget(4, 4, targetOptions), new THREE.WebGLRenderTarget(4, 4, targetOptions)];

    this.uniforms = {
      uRes: { value: new THREE.Vector2(4, 4) },
      uCamPos: { value: new THREE.Vector3() },
      uCamDir: { value: new THREE.Vector3() },
      uCamRight: { value: new THREE.Vector3() },
      uCamUp: { value: new THREE.Vector3() },
      uTanFov: { value: new THREE.Vector2(1, 1) },
      uJitter: { value: new THREE.Vector2() },
      uCenter: { value: new THREE.Vector2() },
      uPrev: { value: null },
      uBlend: { value: 1 },
      uC: { value: new THREE.Vector4() },
      uSlice: { value: 0 },
      uTwist: { value: 0 },
      uFold: { value: 1 },
      uShift: { value: new THREE.Vector3() },
      uIters: { value: 18 },
      uBound: { value: 3 },
      uRough: { value: 0.3 },
      uGlow: { value: 0.5 },
      uSteps: { value: 120 },
      uQuality: { value: 0 },
    };
    this.displayUniforms = {
      uImage: { value: null },
      uExposure: { value: 1 },
      uSeed: { value: 0 },
    };
    const quad = new THREE.PlaneGeometry(2, 2);
    const flat = { depthTest: false, depthWrite: false };
    this.fractal = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRACTAL, ...flat,
    }));
    this.display = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      uniforms: this.displayUniforms, vertexShader: VERTEX, fragmentShader: DISPLAY, ...flat,
    }));
    this.fractal.frustumCulled = false;
    this.display.frustumCulled = false;
    this.flatCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    document.addEventListener('visibilitychange', () => this.schedule());
    this.resize();
    this.schedule();
  }

  // ---- state ---------------------------------------------------------------

  set(changes) {
    for (const [key, value] of Object.entries(changes)) {
      this.params[key] = Array.isArray(value) ? [...value] : value;
    }
    this.invalidate();
    this.onChange(this.params);
  }

  // Tell the piece how much of the canvas the page's panels cover, so the
  // shape is centered and sized in the part that is left.
  setInsets(left, right) {
    this.insets = { left, right };
    const width = this.canvas.getBoundingClientRect().width || 1;
    this.uniforms.uCenter.value.set((left - right) / width, 0);
    this.invalidate();
  }

  // The share of the canvas width that is free of panels.
  get freeWidth() {
    const width = this.canvas.getBoundingClientRect().width || 1;
    return Math.max(0.3, 1 - (this.insets.left + this.insets.right) / width);
  }

  invalidate() {
    this.sample = 0;
    this.band = 0;
    this.dirty = true;
    this.schedule();
  }

  get moving() {
    const m = this.motion;
    if (!m.playing) return false;
    return (m.sliceAmp > 0 && m.sliceSpeed > 0) || (m.twistAmp > 0 && m.twistSpeed > 0) ||
      (m.loopScale > 0 && m.loopSpeed > 0) || m.orbit !== 0;
  }

  // The parameters as drawn this instant: the base values plus any drift.
  current() {
    const p = this.params;
    const m = this.motion;
    const turn = Math.PI * 2;
    const t = this.clock;
    const now = { c: [...p.c], slice: p.slice, twist: p.twist * turn };
    if (m.playing) {
      now.slice += m.sliceAmp * Math.sin(m.sliceSpeed * t * turn);
      now.twist += m.twistAmp * Math.sin(m.twistSpeed * t * turn) * turn;
      if (m.loopScale > 0) {
        // c wanders on a slow closed-ish curve around its base value.
        const rates = [0.77, 1.13, 0.91, 1.27];
        const phases = [0.0, 1.1, 2.2, 0.7];
        const radii = [0.65, 0.35, 0.28, 0.42];
        for (let k = 0; k < 4; k += 1) {
          now.c[k] += m.loopScale * radii[k] * Math.sin(rates[k] * m.loopSpeed * t * turn + phases[k]);
        }
        const norm = Math.hypot(...now.c);
        if (norm > 1.2) now.c = now.c.map((x) => (x * 1.2) / norm);
      }
    }
    return now;
  }

  // ---- drawing ---------------------------------------------------------------

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = Math.max(2, Math.round(rect.width * dpr));
    let height = Math.max(2, Math.round(rect.height * dpr));
    const over = Math.sqrt((width * height) / this.maxPixels);
    if (over > 1) {
      width = Math.round(width / over);
      height = Math.round(height / over);
    }
    this.fullWidth = width;
    this.fullHeight = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  schedule() {
    if (this.pending || document.hidden) return;
    if (!this.moving && !this.dirty && this.sample >= this.restSamples) return;
    this.pending = requestAnimationFrame((time) => this.tick(time));
  }

  tick(time) {
    this.pending = null;
    const elapsed = this.last ? (time - this.last) / 1000 : 0;
    this.last = time;
    const moving = this.moving;
    if (moving) {
      const step = Math.min(elapsed, 0.1);
      this.clock += step;
      if (this.motion.orbit) {
        const angle = THREE.MathUtils.degToRad(this.motion.orbit) * step;
        this.camera.position.sub(this.controls.target).applyAxisAngle(UP, angle).add(this.controls.target);
      }
    }
    const cameraMoved = this.controls.update();
    const atRest = !moving && !cameraMoved && !this.dirty;
    this.dirty = false;

    if (!atRest) {
      // While things move, trade resolution for a steady frame rate.
      if (elapsed > 0 && elapsed < 0.5) {
        this.smoothed = this.smoothed ? this.smoothed * 0.85 + elapsed * 0.15 : elapsed;
        if (this.smoothed > 0.034) this.scale = Math.max(0.28, this.scale * 0.94);
        else if (this.smoothed < 0.021) this.scale = Math.min(1, this.scale * 1.03);
      }
      this.sample = 0;
      this.band = 0;
      this.draw(this.scale, false, 0, 1);
      this.present();
    } else {
      // At rest the picture refines pass by pass. Each pass is drawn in
      // bands, one per frame, so a slow graphics card still answers the
      // pointer. The band count follows how long a band takes.
      if (this.band === 0 && this.sample > 0 && elapsed > 0) {
        if (elapsed > 0.055) this.bands = Math.min(64, this.bands * 2);
        else if (elapsed < 0.014) this.bands = Math.max(1, this.bands >> 1);
      }
      this.draw(1, true, this.band, this.bands);
      this.band += 1;
      if (this.band >= this.bands) {
        this.band = 0;
        this.present();
        this.sample += 1;
        if (this.sample === this.restSamples) this.onStatus(this.describe());
      }
    }
    if (!this.moving && this.sample >= this.restSamples) this.last = 0;
    this.schedule();
  }

  // Draw one band of one pass into the working target. `band` of `bands`
  // counts rows from the bottom; a moving frame is a single band.
  draw(scale, atRest, band, bands) {
    const width = Math.max(2, Math.round(this.fullWidth * scale));
    const height = Math.max(2, Math.round(this.fullHeight * scale));
    for (const target of this.targets) {
      if (target.width !== width || target.height !== height) {
        target.setSize(width, height);
        this.sample = 0;
      }
    }

    const now = this.current();
    const p = this.params;
    const u = this.uniforms;
    u.uRes.value.set(width, height);
    u.uC.value.set(...now.c);
    u.uSlice.value = now.slice;
    u.uTwist.value = now.twist;
    u.uFold.value = p.fold;
    u.uShift.value.set(...p.shift);
    u.uIters.value = Math.round(p.iters);
    u.uRough.value = p.rough;
    u.uGlow.value = p.glow;
    u.uSteps.value = atRest ? 280 : 120;
    u.uQuality.value = atRest ? 1 : 0;
    // Every point of the surface lies inside this radius (see boundRadius).
    u.uBound.value = boundRadius(now.c, now.slice, p.fold, p.shift);

    const camera = this.camera;
    camera.updateMatrixWorld(true);
    camera.getWorldDirection(u.uCamDir.value);
    u.uCamUp.value.set(0, 1, 0).applyQuaternion(camera.quaternion);
    u.uCamRight.value.crossVectors(u.uCamDir.value, u.uCamUp.value).normalize();
    u.uCamPos.value.copy(camera.position);
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    u.uTanFov.value.set(tan * camera.aspect, tan);

    // Each resting pass looks through a slightly different point of the
    // pixel and is averaged into the passes before it.
    const n = atRest ? this.sample : 0;
    if (n > 0) u.uJitter.value.set(halton(n, 2) - 0.5, halton(n, 3) - 0.5);
    else u.uJitter.value.set(0, 0);
    u.uBlend.value = 1 / (n + 1);

    const [read, write] = this.targets;
    const from = Math.floor((height * band) / bands);
    const to = Math.floor((height * (band + 1)) / bands);
    write.scissorTest = bands > 1;
    write.scissor.set(0, from, width, to - from);
    u.uPrev.value = read.texture;
    this.renderer.setRenderTarget(write);
    this.renderer.render(this.fractal, this.flatCamera);
  }

  // Show the pass just finished, and make it the picture so far.
  present() {
    this.targets.reverse();
    this.displayUniforms.uImage.value = this.targets[0].texture;
    this.displayUniforms.uExposure.value = this.params.exposure;
    this.displayUniforms.uSeed.value = (this.sample * 0.618) % 1;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.display, this.flatCamera);
  }

  // Draw a finished still right now, without waiting for animation frames.
  still(samples = this.restSamples) {
    this.band = 0;
    this.sample = 0;
    for (let i = 0; i < samples; i += 1) {
      this.draw(1, true, 0, 1);
      this.present();
      this.sample += 1;
    }
    this.dirty = false;
  }

  describe() {
    const now = this.current();
    return {
      c: now.c,
      slice: now.slice,
      twist: now.twist / (Math.PI * 2),
      moving: this.moving,
      sample: this.sample,
      samples: this.restSamples,
      scale: this.scale,
    };
  }

  // Pull the camera back, along its current direction, until the shape fits.
  frame() {
    // While the shape sways, fit the largest it gets over the sway.
    const p = this.params;
    const m = this.motion;
    const turn = Math.PI * 2;
    const phases = m.playing ? [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]] : [[0, 0]];
    let reach = 0;
    for (const [twistSide, sliceSide] of phases) {
      const now = {
        c: p.c,
        slice: p.slice + sliceSide * m.sliceAmp,
        twist: (p.twist + twistSide * m.twistAmp) * turn,
      };
      reach = Math.max(reach, measure(now, p).reach);
    }
    const radius = reach > 0 ? reach : 1.5;
    const half = THREE.MathUtils.degToRad(this.camera.fov * 0.5);
    const fit = Math.min(half, Math.atan(Math.tan(half) * this.camera.aspect * this.freeWidth));
    const distance = (radius * 1.12) / Math.sin(fit);
    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 1e-9) direction.set(0, 0, 1);
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(direction.normalize().multiplyScalar(distance));
    this.controls.update();
    this.invalidate();
    return radius;
  }
}

const MIRROR = [-0.5, -0.8090169943749475, 0.3090169943749474];

// The distance estimate again, on the CPU: the same arithmetic as the shader.
// `now` holds c, slice and twist (radians); fold, shift and iters come from p.
export function distanceEstimate(x, y, z, now, p) {
  let fx = x, fy = y, fz = z;
  for (let i = 0; i < 5; i += 1) {
    fx = Math.abs(fx);
    fy = Math.abs(fy);
    const d = Math.min(0, fx * MIRROR[0] + fy * MIRROR[1] + fz * MIRROR[2]);
    fx -= 2 * d * MIRROR[0];
    fy -= 2 * d * MIRROR[1];
    fz -= 2 * d * MIRROR[2];
  }
  let zx = x + (fx - x) * p.fold - p.shift[0];
  let zy = y + (fy - y) * p.fold - p.shift[1];
  let zz = z + (fz - z) * p.fold - p.shift[2];
  let zw = now.slice;
  const ct = Math.cos(now.twist), st = Math.sin(now.twist);
  const [cx, cy, cz, cw] = now.c;
  let dz = 1;
  let r2 = zx * zx + zy * zy + zz * zz + zw * zw;
  const iters = Math.round(p.iters);
  for (let i = 0; i < iters; i += 1) {
    const tz = ct * zz - st * zw;
    zw = st * zz + ct * zw;
    zz = tz;
    dz *= 2 * Math.sqrt(r2);
    const w = zw;
    zw = w * w - (zx * zx + zy * zy + zz * zz) + cw;
    zx = 2 * w * zx + cx;
    zy = 2 * w * zy + cy;
    zz = 2 * w * zz + cz;
    r2 = zx * zx + zy * zy + zz * zz + zw * zw;
    if (r2 > 1e4) break;
  }
  if (r2 < 4) return 0;
  const r = Math.sqrt(r2);
  return (0.5 * r * Math.log(r)) / dz;
}

// Probe the shape from many directions: how far out its surface reaches, and
// what share of the probes found any surface at all.
export function measure(now, p, directions = 96) {
  const bound = boundRadius(now.c, now.slice, p.fold, p.shift);
  const golden = Math.PI * (3 - Math.sqrt(5));
  let reach = 0;
  let hits = 0;
  for (let k = 0; k < directions; k += 1) {
    const y = 1 - (2 * (k + 0.5)) / directions;
    const ring = Math.sqrt(1 - y * y);
    const x = ring * Math.cos(golden * k);
    const z = ring * Math.sin(golden * k);
    let t = bound; // walk inward along the ray toward the origin
    for (let step = 0; step < 420 && t > 0.01; step += 1) {
      const d = distanceEstimate(x * t, y * t, z * t, now, p);
      if (d < 0.0015) {
        hits += 1;
        reach = Math.max(reach, t);
        break;
      }
      t -= Math.max(d * 0.45, 0.002);
    }
  }
  return { reach, coverage: hits / directions, bound };
}

// Radius of a sphere, centered on the origin, that contains the surface.
// Points with |z| above R = (1 + sqrt(1 + 4|c|)) / 2 escape, so the set has
// |q| <= R. Folding blends p with its mirror image, which can shrink it by
// |2·fold − 1| at worst, and the shift moves it by |shift|.
export function boundRadius(c, slice, fold, shift) {
  const escape = (1 + Math.sqrt(1 + 4 * Math.hypot(...c))) / 2;
  const inSlice = Math.sqrt(Math.max(0.05, escape * escape - slice * slice));
  const shrink = Math.max(Math.abs(2 * fold - 1), 0.2);
  return Math.min(12, (inSlice + Math.hypot(...shift)) / shrink + 0.05);
}

// ---- from a sequence to a shape ----------------------------------------------

// Kyte–Doolittle hydropathy.
const HYDROPATHY = {
  I: 4.5, V: 4.2, L: 3.8, F: 2.8, C: 2.5, M: 1.9, A: 1.8, G: -0.4, T: -0.7, S: -0.8,
  W: -0.9, Y: -1.3, P: -1.6, H: -3.2, E: -3.5, Q: -3.5, D: -3.5, N: -3.5, K: -3.9, R: -4.5,
};

const unit = (value, low, high) => Math.min(1, Math.max(0, (value - low) / (high - low)));

// Shannon entropy of the k-letter words in a sequence, as a share of the most
// it could be for a sequence that long over an alphabet that size.
function wordEntropy(sequence, k, alphabetSize) {
  const counts = new Map();
  const total = sequence.length - k + 1;
  if (total < 2) return 1;
  for (let i = 0; i < total; i += 1) {
    const word = sequence.slice(i, i + k);
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) entropy -= (count / total) * Math.log2(count / total);
  return entropy / Math.log2(Math.min(alphabetSize ** k, total));
}

const count = (sequence, letters) => {
  let n = 0;
  for (const letter of sequence) if (letters.includes(letter)) n += 1;
  return n;
};

// Five numbers between 0 and 1 that summarize a sequence, plus the plain
// measurements they came from. Returns null if there is too little to read.
export function readSequence(raw) {
  const sequence = String(raw || '')
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('>'))
    .join('')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  const length = sequence.length;
  if (length < 12) return null;

  if (/^[ACGTUN]+$/.test(sequence)) {
    const dna = sequence.replace(/U/g, 'T');
    const a = count(dna, 'A'), c = count(dna, 'C'), g = count(dna, 'G'), t = count(dna, 'T');
    const known = Math.max(1, a + c + g + t);
    const gc = (g + c) / known;
    const cpg = (dna.split('CG').length - 1) * length / Math.max(1, c * g);
    const skew = (g - c) / Math.max(1, g + c);
    const complexity = wordEntropy(dna, 3, 4);
    return {
      kind: 'DNA',
      length,
      measured: { 'GC content': gc, 'CpG, observed over expected': cpg, 'GC skew': skew, complexity },
      units: [unit(gc, 0.25, 0.75), unit(cpg, 0.2, 1.4), unit(skew, -0.25, 0.25),
        unit(Math.log10(length), 1.6, 5), unit(complexity, 0.8, 1)],
      lean: [a / known - 0.25, c / known - 0.25, g / known - 0.25],
    };
  }

  let hydropathy = 0;
  for (const letter of sequence) hydropathy += HYDROPATHY[letter] ?? 0;
  hydropathy /= length;
  const aromatic = count(sequence, 'FWY') / length;
  const charge = (count(sequence, 'KR') + 0.1 * count(sequence, 'H') - count(sequence, 'DE')) / length;
  const complexity = wordEntropy(sequence, 2, 20);
  return {
    kind: 'protein',
    length,
    measured: { hydropathy, 'aromatic share': aromatic, 'charge per residue': charge, complexity },
    units: [unit(hydropathy, -1.2, 1.0), unit(aromatic, 0.02, 0.16), unit(charge, -0.1, 0.1),
      unit(Math.log10(length), 1.6, 3.4), unit(complexity, 0.6, 1)],
    lean: [count(sequence, 'AGSTP') / length - 0.3, count(sequence, 'DEKRHNQ') / length - 0.3,
      count(sequence, 'ILVMFWYC') / length - 0.4],
  };
}

// The shape for a reading. Proteins land among the pitted and spined forms,
// DNA among the faceted ones. Each measurement moves one thing:
//   first  → the real part of c            second → the twist
//   third  → where the cut is taken        fourth → the detail
//   fifth  → how far the set is pushed off center (plain sequences go further)
// and the makeup of the sequence points the imaginary part of c.
export function shapeFromReading(reading) {
  const [first, second, third, fourth, fifth] = reading.units;
  const real = reading.kind === 'DNA' ? 0.14 + 0.21 * first : -0.78 + 0.43 * first;
  const norm = Math.hypot(...reading.lean) || 1;
  const size = 0.03 + 0.22 * (1 - fifth);
  const shape = {
    c: [...reading.lean.map((x) => (x / norm) * size), real].map((x) => +x.toFixed(4)),
    slice: +(-0.15 + 0.75 * third).toFixed(3),
    twist: +(0.07 + 0.15 * second).toFixed(4),
    fold: 1,
    shift: [0.62, 0.62, 0.3].map((x) => +(x * 0.35 * (1 - fifth)).toFixed(3)),
    iters: Math.round(13 + 9 * fourth),
  };
  // Make sure there is something to see. If most probes find no surface,
  // bring the shape back toward the middle of the well-behaved range.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const now = { c: shape.c, slice: shape.slice, twist: shape.twist * Math.PI * 2 };
    if (measure(now, shape, 64).coverage >= 0.4) break;
    shape.shift = shape.shift.map((x) => +(x * 0.4).toFixed(3));
    shape.slice = +((shape.slice + 0.3) / 2).toFixed(3);
    shape.twist = +((shape.twist + 0.12) / 2).toFixed(4);
    shape.c = shape.c.map((x, k) => (k < 3 ? +(x * 0.6).toFixed(4) : x));
  }
  return shape;
}

