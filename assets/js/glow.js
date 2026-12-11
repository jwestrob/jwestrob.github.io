// A small finishing pass shared by the art pieces: the scene is drawn into a
// high-range buffer, bright parts spill a soft halo, and the result is exposed
// like a photograph. Needs WebGL 2 with float render targets (three.js enables them).

import * as THREE from 'three';

const VERTEX = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// Halve the picture with a wide, smooth filter so small bright points do not flicker.
const SHRINK = /* glsl */ `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 outColor;
vec3 tap(float x, float y) { return texture(uTex, vUv + uTexel * vec2(x, y)).rgb; }
void main() {
  vec3 center = tap(0.0, 0.0);
  vec3 inner = tap(-1.0, 1.0) + tap(1.0, 1.0) + tap(-1.0, -1.0) + tap(1.0, -1.0);
  vec3 edges = tap(0.0, 2.0) + tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, -2.0);
  vec3 corners = tap(-2.0, 2.0) + tap(2.0, 2.0) + tap(-2.0, -2.0) + tap(2.0, -2.0);
  outColor = vec4(center * 0.125 + inner * 0.125 + edges * 0.0625 + corners * 0.03125, 1.0);
}`;

const TENT = /* glsl */ `
vec3 tent(sampler2D tex, vec2 uv, vec2 t) {
  vec3 sum = texture(tex, uv).rgb * 4.0;
  sum += (texture(tex, uv + vec2(t.x, 0.0)).rgb + texture(tex, uv - vec2(t.x, 0.0)).rgb
        + texture(tex, uv + vec2(0.0, t.y)).rgb + texture(tex, uv - vec2(0.0, t.y)).rgb) * 2.0;
  sum += texture(tex, uv + t).rgb + texture(tex, uv - t).rgb
       + texture(tex, uv + vec2(t.x, -t.y)).rgb + texture(tex, uv + vec2(-t.x, t.y)).rgb;
  return sum / 16.0;
}`;

// Walk back up, adding each size of blur to the next finer one.
const GROW = /* glsl */ `
precision highp float;
uniform sampler2D uCoarse;
uniform sampler2D uFine;
uniform vec2 uTexel;
uniform float uWeight;
in vec2 vUv;
out vec4 outColor;
${TENT}
void main() {
  outColor = vec4(texture(uFine, vUv).rgb * uWeight + tent(uCoarse, vUv, uTexel), 1.0);
}`;

const EXPOSE = /* glsl */ `
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uHalo;
uniform vec2 uTexel;
uniform float uExposure;
uniform float uGlow;
uniform float uVignette;
uniform float uKeepHue;
uniform vec3 uHaloTint;
in vec2 vUv;
out vec4 outColor;
${TENT}
float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 color = texture(uScene, vUv).rgb + uGlow * uHaloTint * tent(uHalo, vUv, uTexel);
  vec2 away = vUv - 0.5;
  color *= uExposure * (1.0 - uVignette * dot(away, away));
  // Bright overlaps burn toward white, as on film. Keeping the hue instead holds a color at full strength.
  float peak = max(color.r, max(color.g, color.b));
  vec3 kept = color * ((1.0 - exp(-peak)) / max(peak, 1e-5));
  color = mix(1.0 - exp(-color), kept, uKeepHue);
  color = pow(color, vec3(1.0 / 2.2));
  color += (grain(gl_FragCoord.xy) - 0.5) / 255.0; // breaks up banding in the dark gradients
  outColor = vec4(color, 1.0);
}`;

function pass(fragmentShader, uniforms) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERTEX, fragmentShader, uniforms,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
}

export class Glow {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {{levels?: number, samples?: number, depth?: boolean}} options
   *   samples > 0 draws the scene with multisampling; depth adds a depth buffer for solid scenes.
   */
  constructor(renderer, { levels = 5, samples = 0, depth = false } = {}) {
    this.renderer = renderer;
    this.levels = levels;
    if (samples > 0) {
      // Ask what the device can multisample in this format, and settle for less if it must.
      const gl = renderer.getContext();
      const offered = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
      samples = offered && offered.length ? Math.min(samples, Math.max(...offered)) : 0;
    }
    const target = (extra = {}) => new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...extra,
    });
    this.scene = target({ samples, depthBuffer: depth });
    this.down = Array.from({ length: levels }, () => target());
    this.up = Array.from({ length: levels - 1 }, () => target());

    this.shrink = pass(SHRINK, { uTex: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.grow = pass(GROW, {
      uCoarse: { value: null }, uFine: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 },
    });
    this.expose = pass(EXPOSE, {
      uScene: { value: null }, uHalo: { value: null }, uTexel: { value: new THREE.Vector2() },
      uExposure: { value: 1 }, uGlow: { value: 0.5 }, uVignette: { value: 0.5 }, uKeepHue: { value: 0 },
      uHaloTint: { value: new THREE.Vector3(1, 1, 1) },
    });

    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(triangle, this.shrink);
    this.quad.frustumCulled = false;
    this.stage = new THREE.Scene();
    this.stage.add(this.quad);
    this.eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.width = 2;
    this.height = 2;
  }

  /** Sizes are in device pixels. */
  setSize(width, height) {
    this.width = Math.max(2, Math.floor(width));
    this.height = Math.max(2, Math.floor(height));
    this.scene.setSize(this.width, this.height);
    let w = this.width, h = this.height;
    for (let i = 0; i < this.levels; i++) {
      w = Math.max(2, w >> 1);
      h = Math.max(2, h >> 1);
      this.down[i].setSize(w, h);
      if (i < this.levels - 1) this.up[i].setSize(w, h);
    }
  }

  draw(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.stage, this.eye);
  }

  /** Finish the picture held in `this.scene` and put it on screen (or into `target`). */
  render({ exposure = 1, glow = 0.5, vignette = 0.5, tint = null, keepHue = 0, target = null } = {}) {
    let source = this.scene;
    for (let i = 0; i < this.levels; i++) {
      this.shrink.uniforms.uTex.value = source.texture;
      this.shrink.uniforms.uTexel.value.set(1 / source.width, 1 / source.height);
      this.draw(this.shrink, this.down[i]);
      source = this.down[i];
    }
    let coarse = this.down[this.levels - 1];
    for (let i = this.levels - 2; i >= 0; i--) {
      this.grow.uniforms.uCoarse.value = coarse.texture;
      this.grow.uniforms.uFine.value = this.down[i].texture;
      this.grow.uniforms.uTexel.value.set(1 / coarse.width, 1 / coarse.height);
      this.grow.uniforms.uWeight.value = 1;
      this.draw(this.grow, this.up[i]);
      coarse = this.up[i];
    }
    const u = this.expose.uniforms;
    u.uScene.value = this.scene.texture;
    u.uHalo.value = coarse.texture;
    u.uTexel.value.set(1 / coarse.width, 1 / coarse.height);
    u.uExposure.value = exposure;
    u.uGlow.value = glow / this.levels;
    u.uVignette.value = vignette;
    u.uKeepHue.value = keepHue;
    if (tint) u.uHaloTint.value.set(tint[0], tint[1], tint[2]);
    this.draw(this.expose, target);
    this.renderer.setRenderTarget(null);
  }

  dispose() {
    [this.scene, ...this.down, ...this.up].forEach((t) => t.dispose());
    [this.shrink, this.grow, this.expose].forEach((m) => m.dispose());
    this.quad.geometry.dispose();
  }
}
