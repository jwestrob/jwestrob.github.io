// The geometry behind the quasicrystal: a cubic lattice in six dimensions, cut by
// a three-dimensional slice. No drawing here, so this file runs anywhere.
//
// Each lattice point n (six whole numbers) has a position along the slice,
//     x = n1 e1 + … + n6 e6,
// and a position across it in the other three dimensions,
//     x' = n1 e1' + … + n6 e6'.
// The e are the six fivefold axes of an icosahedron. A point belongs to the
// quasicrystal when x' falls inside a window: the shadow of the unit cube, which
// is a rhombic triacontahedron.

const PHI = (1 + Math.sqrt(5)) / 2;
const NORM = Math.sqrt(2 + PHI);
const scaled = (rows) => rows.map((v) => v.map((x) => x / NORM));

export const PAR = scaled([[1, PHI, 0], [-1, PHI, 0], [0, 1, PHI], [0, -1, PHI], [PHI, 0, 1], [PHI, 0, -1]]);
export const PERP = scaled([[PHI, -1, 0], [-PHI, -1, 0], [0, PHI, -1], [0, -PHI, -1], [-1, 0, PHI], [-1, 0, -PHI]]);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const L = Math.hypot(a[0], a[1], a[2]); return [a[0] / L, a[1] / L, a[2] / L]; };

/** The window's fifteen pairs of faces: a point x' is inside when |x'·normal| < half for each. */
export const FACES = [];
for (let i = 0; i < 6; i++) {
  for (let j = i + 1; j < 6; j++) {
    const normal = unit(cross(PERP[i], PERP[j]));
    FACES.push({ normal, half: 0.5 * PERP.reduce((sum, e) => sum + Math.abs(dot(e, normal)), 0) });
  }
}
export const WINDOW_REACH = PHI; // distance from the window's center to its farthest corner
export const WINDOW_BALL = Math.cbrt((3 * 4 * Math.sqrt(5 + 2 * Math.sqrt(5))) / (4 * Math.PI)); // ball of equal volume

/** How far inside the window a point is; negative outside. */
export function inside(x, y, z) {
  let least = Infinity;
  for (const { normal, half } of FACES) {
    const d = half - Math.abs(x * normal[0] + y * normal[1] + z * normal[2]);
    if (d < least) least = d;
  }
  return least;
}

/** The icosahedron's 31 axes of symmetry, as unit vectors (one per line). */
export const AXES = (() => {
  const corners = [...PAR, ...PAR.map((v) => v.map((x) => -x))];
  const near = (a, b) => Math.abs(dot(a, b) - 1 / Math.sqrt(5)) < 1e-9;
  const lines = [];
  const add = (v, fold) => {
    const u = unit(v);
    if (!lines.some((line) => line.fold === fold && Math.abs(Math.abs(dot(line.axis, u)) - 1) < 1e-9)) lines.push({ axis: u, fold });
  };
  PAR.forEach((v) => add(v, 5));
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      if (!near(corners[i], corners[j])) continue;
      add([0, 1, 2].map((c) => corners[i][c] + corners[j][c]), 2);
      for (let k = j + 1; k < 12; k++) {
        if (near(corners[i], corners[k]) && near(corners[j], corners[k])) add([0, 1, 2].map((c) => corners[i][c] + corners[j][c] + corners[k][c]), 3);
      }
    }
  }
  return lines;
})();

function inverse3(m) {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

/**
 * Every lattice point within `radius` along the slice whose position across it is
 * inside the window, or outside it by less than `margin`.
 * Returns positions along (par) and across (perp) the slice, and the six whole numbers.
 */
export function enumerate(radius, margin = 0) {
  const reach = WINDOW_REACH + margin;
  const rho2 = (radius * radius + reach * reach) / 2; // |n|² = (|x|² + |x'|²) / 2
  const rho = Math.floor(Math.sqrt(rho2));
  // x' = A a + B b, with a the first three whole numbers and b the last three.
  const B = [0, 1, 2].map((r) => [PERP[3][r], PERP[4][r], PERP[5][r]]);
  const Binv = inverse3(B);
  const spread = Binv.map((row) => reach * Math.hypot(row[0], row[1], row[2]));
  const par = [], perp = [], whole = [];
  const R2 = radius * radius;
  for (let a0 = -rho; a0 <= rho; a0++) {
    for (let a1 = -rho; a1 <= rho; a1++) {
      for (let a2 = -rho; a2 <= rho; a2++) {
        const a2sum = a0 * a0 + a1 * a1 + a2 * a2;
        if (a2sum > rho2) continue;
        const qx = a0 * PERP[0][0] + a1 * PERP[1][0] + a2 * PERP[2][0];
        const qy = a0 * PERP[0][1] + a1 * PERP[1][1] + a2 * PERP[2][1];
        const qz = a0 * PERP[0][2] + a1 * PERP[1][2] + a2 * PERP[2][2];
        const px = a0 * PAR[0][0] + a1 * PAR[1][0] + a2 * PAR[2][0];
        const py = a0 * PAR[0][1] + a1 * PAR[1][1] + a2 * PAR[2][1];
        const pz = a0 * PAR[0][2] + a1 * PAR[1][2] + a2 * PAR[2][2];
        // b must land A a + B b near zero, so it sits near -B⁻¹ A a.
        const t0 = -(Binv[0][0] * qx + Binv[0][1] * qy + Binv[0][2] * qz);
        const t1 = -(Binv[1][0] * qx + Binv[1][1] * qy + Binv[1][2] * qz);
        const t2 = -(Binv[2][0] * qx + Binv[2][1] * qy + Binv[2][2] * qz);
        for (let b0 = Math.ceil(t0 - spread[0]); b0 <= t0 + spread[0]; b0++) {
          for (let b1 = Math.ceil(t1 - spread[1]); b1 <= t1 + spread[1]; b1++) {
            for (let b2 = Math.ceil(t2 - spread[2]); b2 <= t2 + spread[2]; b2++) {
              if (a2sum + b0 * b0 + b1 * b1 + b2 * b2 > rho2) continue;
              const x = px + b0 * PAR[3][0] + b1 * PAR[4][0] + b2 * PAR[5][0];
              const y = py + b0 * PAR[3][1] + b1 * PAR[4][1] + b2 * PAR[5][1];
              const z = pz + b0 * PAR[3][2] + b1 * PAR[4][2] + b2 * PAR[5][2];
              if (x * x + y * y + z * z > R2) continue;
              const u = qx + b0 * PERP[3][0] + b1 * PERP[4][0] + b2 * PERP[5][0];
              const v = qy + b0 * PERP[3][1] + b1 * PERP[4][1] + b2 * PERP[5][1];
              const w = qz + b0 * PERP[3][2] + b1 * PERP[4][2] + b2 * PERP[5][2];
              if (inside(u, v, w) < -margin) continue;
              par.push(x, y, z);
              perp.push(u, v, w);
              whole.push(a0, a1, a2, b0, b1, b2);
            }
          }
        }
      }
    }
  }
  return { count: par.length / 3, par: new Float32Array(par), perp: new Float32Array(perp), whole: new Int8Array(whole) };
}

/** Pairs of points one step apart along one of the six axes: the edges of the tiling. */
export function bonds(set) {
  const key = (i, bump = -1) => {
    let k = 0;
    for (let c = 5; c >= 0; c--) k = k * 64 + set.whole[6 * i + c] + 32 + (c === bump ? 1 : 0);
    return k;
  };
  const where = new Map();
  for (let i = 0; i < set.count; i++) where.set(key(i), i);
  const pairs = [];
  for (let i = 0; i < set.count; i++) {
    for (let c = 0; c < 6; c++) {
      const j = where.get(key(i, c));
      if (j !== undefined) pairs.push(i, j);
    }
  }
  return new Uint32Array(pairs);
}

/**
 * Diffraction peaks out to `reachK`, as [kx, ky, kz, strength] with strength at most 1.
 * A peak sits at k = π Σ n e, and is strong when k' = π Σ n e' is small. The window
 * is treated as a ball of equal volume, which is close for the strong peaks.
 */
export function peaks(reachK, floor = 0.004, span = 3) {
  const out = [];
  const n = [0, 0, 0, 0, 0, 0];
  const walk = (c) => {
    if (c === 6) {
      let kx = 0, ky = 0, kz = 0, qx = 0, qy = 0, qz = 0;
      for (let i = 0; i < 6; i++) {
        kx += n[i] * PAR[i][0]; ky += n[i] * PAR[i][1]; kz += n[i] * PAR[i][2];
        qx += n[i] * PERP[i][0]; qy += n[i] * PERP[i][1]; qz += n[i] * PERP[i][2];
      }
      const k = Math.PI * Math.hypot(kx, ky, kz);
      if (k > reachK) return;
      const x = Math.PI * Math.hypot(qx, qy, qz) * WINDOW_BALL;
      const amplitude = x < 1e-6 ? 1 : (3 * (Math.sin(x) - x * Math.cos(x))) / (x * x * x);
      const strength = amplitude * amplitude;
      if (strength >= floor) out.push(Math.PI * kx, Math.PI * ky, Math.PI * kz, strength);
      return;
    }
    for (n[c] = -span; n[c] <= span; n[c]++) walk(c + 1);
  };
  walk(0);
  return new Float32Array(out);
}
