const PROFILE_URL = "https://scholar.google.com/citations?user=AqcNAskAAAAJ";
const STRUCTURE_URL = "/data/structures/protein-fragment.json";
const GAIA_PAPER_ID = "AqcNAskAAAAJ:-f6ydRqryjwC";
const FEATURED_PAPERS = new Map([
  [
    GAIA_PAPER_ID,
    { rank: 0 },
  ],
  [
    "AqcNAskAAAAJ:aqlVkmm33-oC",
    { rank: 1 },
  ],
  [
    "AqcNAskAAAAJ:UebtZRa9Y70C",
    { rank: 2 },
  ],
]);

const $ = (selector, root = document) => root.querySelector(selector);

// The standard pLDDT confidence bands, recolored for a black page: gold for
// very high confidence, warm gray for confident, copper and red below that.
const PLDDT_BANDS = [
  { min: 90, rgb: [242, 200, 72], label: "above 90" },
  { min: 70, rgb: [168, 160, 143], label: "70 to 90" },
  { min: 50, rgb: [196, 112, 58], label: "50 to 70" },
  { min: -Infinity, rgb: [168, 62, 52], label: "below 50" },
];
const CHUNK = 5;
const CA_SPACING = 3.8; // Å between neighboring alpha carbons
const CONTACT_CUTOFF = 8; // Å between alpha carbons that count as touching
const MIN_SEP = 4;
const MAX_SEP = 48;
const DRAW_MS = 3800;

// One protein, two drawings of it that share a cursor: the chain in three
// dimensions, and the same chain laid flat as a frieze of its contacts.
class ProteinFigure {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.glow = $("#structure-glow");
    this.glowContext = this.glow?.getContext("2d");
    this.frieze = $("#frieze-canvas");
    this.friezeContext = this.frieze?.getContext("2d");
    this.loading = $("#structure-loading");
    this.readout = $("#figure-readout");
    this.scaleBar = $("#scale-bar");

    this.model = null;
    this.rotationX = -0.5;
    this.rotationY = 0.3;
    this.spin = 0;
    this.progress = 0;
    this.drawStart = 0;
    this.active = null;
    this.window = 35;
    this.dragging = false;
    this.dragOrigin = null;
    this.hovering = false;
    this.visible = true;
    this.dirty = true;
    this.frame = null;
    this.lastFrame = 0;
    this.mobileQuery = matchMedia("(max-width: 700px)");
    this.reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
    this.lowPower =
      (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
      (navigator.deviceMemory && navigator.deviceMemory <= 4);

    this.bind();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);
    if (this.frieze) this.resizeObserver.observe(this.frieze.parentElement);
    this.visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        this.visible = entry.isIntersecting;
        this.schedule();
      },
      { threshold: 0.05 },
    );
    this.visibilityObserver.observe(canvas);
    this.load();
  }

  // Phones, reduced-motion settings, and small machines get a still drawing.
  get stillMode() {
    return this.mobileQuery.matches || this.reducedQuery.matches || this.lowPower;
  }

  async load() {
    try {
      const response = await fetch(STRUCTURE_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.model = await response.json();
      this.prepare();
      this.loading.hidden = true;
      if (this.reducedQuery.matches || arrivedFromThisSite()) this.progress = 1;
      this.resize();
      this.schedule();
    } catch (error) {
      this.loading.textContent = "The structure did not load. Reload the page to try again.";
      console.warn("Structure:", error);
    }
  }

  prepare() {
    const points = this.model.points;
    const count = points.length;
    this.count = count;
    this.coords = alignToPrincipalAxes(points);
    this.plddt = Float32Array.from(points, (point) => point[3]);
    this.band = new Uint8Array(count);
    for (let i = 0; i < count; i += 1) {
      this.band[i] = PLDDT_BANDS.findIndex((band) => this.plddt[i] >= band.min);
    }
    this.sx = new Float32Array(count);
    this.sy = new Float32Array(count);
    this.sz = new Float32Array(count);
    this.chunks = [];
    for (let start = 0; start < count; start += CHUNK) {
      this.chunks.push({ start, end: Math.min(start + CHUNK, count), depth: 0 });
    }

    // Model units to ångströms, from the fixed spacing of neighboring alpha carbons.
    const coords = this.coords;
    const steps = [];
    for (let i = 1; i < count; i += 1) {
      steps.push(
        Math.hypot(
          coords[i * 3] - coords[i * 3 - 3],
          coords[i * 3 + 1] - coords[i * 3 - 2],
          coords[i * 3 + 2] - coords[i * 3 - 1],
        ),
      );
    }
    steps.sort((a, b) => a - b);
    this.angstromsPerUnit = CA_SPACING / (steps[steps.length >> 1] || 1);

    // Contacts: residue pairs close in space and 4 to 48 apart in sequence.
    const cutoff = (CONTACT_CUTOFF / this.angstromsPerUnit) ** 2;
    const mids = [];
    const seps = [];
    const golds = [];
    const degree = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const last = Math.min(count - 1, i + MAX_SEP);
      for (let j = i + MIN_SEP; j <= last; j += 1) {
        const dx = coords[i * 3] - coords[j * 3];
        const dy = coords[i * 3 + 1] - coords[j * 3 + 1];
        const dz = coords[i * 3 + 2] - coords[j * 3 + 2];
        if (dx * dx + dy * dy + dz * dz > cutoff) continue;
        mids.push((i + j) / 2);
        seps.push(j - i);
        golds.push((this.plddt[i] + this.plddt[j]) / 2 >= PLDDT_BANDS[0].min ? 1 : 0);
        degree[i] += 1;
        degree[j] += 1;
      }
    }
    this.contactMid = Float32Array.from(mids);
    this.contactSep = Uint8Array.from(seps);
    this.contactGold = Uint8Array.from(golds);

    // Repeat length: the shift at which the contact pattern best matches itself.
    const period = repeatPeriod(degree);
    if (period) {
      this.window = Math.round(period / 2);
      for (const node of document.querySelectorAll("[data-measure='period']")) {
        node.textContent = String(period);
      }
    }

    const key = $("#structure-key");
    if (key) {
      const present = new Set(this.band);
      key.replaceChildren(
        ...PLDDT_BANDS.flatMap((band, index) => {
          if (!present.has(index)) return [];
          const item = document.createElement("span");
          item.style.setProperty("--swatch", `rgb(${band.rgb.join(",")})`);
          item.textContent = band.label;
          return [item];
        }),
      );
    }
    if (this.frieze) {
      this.frieze.setAttribute("aria-valuemin", "1");
      this.frieze.setAttribute("aria-valuemax", String(count));
    }
  }

  bind() {
    const canvas = this.canvas;
    canvas.addEventListener("pointerdown", (event) => {
      this.dragging = true;
      this.dragOrigin = {
        x: event.clientX,
        y: event.clientY,
        rx: this.rotationX,
        ry: this.rotationY,
      };
      canvas.setPointerCapture(event.pointerId);
      this.setActive(null);
    });

    canvas.addEventListener("pointermove", (event) => {
      if (this.dragging && this.dragOrigin) {
        this.rotationY = this.dragOrigin.ry + (event.clientX - this.dragOrigin.x) * 0.009;
        this.rotationX = this.dragOrigin.rx + (event.clientY - this.dragOrigin.y) * 0.009;
        this.invalidate();
      } else if (event.pointerType === "mouse" && this.model) {
        this.hovering = true;
        this.setActive(this.residueAt(event));
      }
    });

    const finish = (event) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.dragOrigin = null;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    canvas.addEventListener("pointerleave", () => {
      this.hovering = false;
      if (!this.dragging) this.setActive(null);
    });

    canvas.addEventListener("keydown", (event) => {
      const step = 0.09;
      if (event.key === "ArrowLeft") this.rotationY -= step;
      else if (event.key === "ArrowRight") this.rotationY += step;
      else if (event.key === "ArrowUp") this.rotationX -= step;
      else if (event.key === "ArrowDown") this.rotationX += step;
      else return;
      event.preventDefault();
      this.invalidate();
    });

    const frieze = this.frieze;
    if (frieze) {
      const scrub = (event) => {
        if (!this.model) return;
        this.setActive(this.residueOnFrieze(event));
      };
      frieze.addEventListener("pointermove", scrub);
      frieze.addEventListener("pointerdown", scrub);
      frieze.addEventListener("pointerleave", () => this.setActive(null));
      frieze.addEventListener("blur", () => this.setActive(null));
      frieze.addEventListener("keydown", (event) => {
        if (!this.model) return;
        const step = event.shiftKey ? this.window * 2 : 5;
        const current = this.active ?? 0;
        let next;
        if (event.key === "ArrowLeft") next = current - step;
        else if (event.key === "ArrowRight") next = current + step;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = this.count - 1;
        else return;
        event.preventDefault();
        this.setActive(Math.max(0, Math.min(this.count - 1, next)));
      });
    }

    const onChange = () => {
      if (this.reducedQuery.matches) this.progress = 1;
      this.resize();
    };
    this.mobileQuery.addEventListener("change", onChange);
    this.reducedQuery.addEventListener("change", onChange);
    document.addEventListener("visibilitychange", () => this.schedule());
  }

  setActive(residue) {
    if (residue === this.active) return;
    this.active = residue;
    if (this.readout) {
      this.readout.textContent =
        residue === null
          ? ""
          : `Residue ${(residue + 1).toLocaleString("en-US")}, confidence ${Math.round(
              this.plddt[residue],
            )}`;
    }
    if (this.frieze && residue !== null) {
      this.frieze.setAttribute("aria-valuenow", String(residue + 1));
    }
    this.invalidate();
  }

  // The drawn residue nearest the pointer, preferring the front of the model.
  residueAt(event) {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * this.canvas.width;
    const y = ((event.clientY - rect.top) / rect.height) * this.canvas.height;
    const reach = (16 * this.dpr) ** 2;
    const limit = Math.round(this.progress * this.count);
    let best = null;
    let bestDepth = -Infinity;
    for (let i = 0; i < limit; i += 1) {
      const dx = this.sx[i] - x;
      const dy = this.sy[i] - y;
      if (dx * dx + dy * dy > reach || this.sz[i] <= bestDepth) continue;
      best = i;
      bestDepth = this.sz[i];
    }
    return best;
  }

  residueOnFrieze(event) {
    const layout = this.layout;
    if (!layout) return null;
    const rect = this.frieze.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y = event.clientY - rect.top;
    const line = Math.max(0, Math.min(layout.lines - 1, Math.floor(y / layout.pitch)));
    const residue = Math.round(line * layout.perLine + x / layout.stepX);
    return Math.max(0, Math.min(this.count - 1, residue));
  }

  invalidate() {
    this.dirty = true;
    this.schedule();
  }

  get animating() {
    if (!this.model || !this.visible || document.hidden) return false;
    return this.progress < 1 || (!this.stillMode && !this.dragging && !this.hovering);
  }

  schedule() {
    if (this.frame || !this.model) return;
    if (!this.animating && !this.dirty) return;
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  tick(time) {
    this.frame = null;
    const elapsed = this.lastFrame ? Math.min(time - this.lastFrame, 100) : 0;
    this.lastFrame = time;
    if (this.animating) {
      if (this.progress < 1) {
        if (!this.drawStart) this.drawStart = time + 250;
        const t = Math.max(0, Math.min(1, (time - this.drawStart) / DRAW_MS));
        // Ease in and out so the chain starts and lands gently.
        this.progress = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
        if (t >= 1) this.progress = 1;
      }
      // One turn takes a little under two minutes.
      if (!this.stillMode || this.progress < 1) this.spin += 0.00006 * elapsed;
      this.dirty = true;
    } else {
      this.lastFrame = 0;
    }
    if (this.dirty) {
      this.dirty = false;
      this.drawStructure();
      this.drawFrieze();
    }
    this.schedule();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const width = Math.max(240, Math.round(rect.width * dpr));
    const height = Math.max(240, Math.round(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    if (this.glow) {
      this.glow.width = Math.round(width / 3);
      this.glow.height = Math.round(height / 3);
    }
    if (this.model) {
      this.layoutFrieze();
      this.updateScaleBar();
    }
    this.invalidate();
  }

  get unitScale() {
    return Math.min(this.canvas.width, this.canvas.height) * 0.47;
  }

  updateScaleBar() {
    if (!this.scaleBar) return;
    const pixelsPerAngstrom = this.unitScale / this.dpr / this.angstromsPerUnit;
    // Pick the round length whose bar is nearest 84 CSS pixels.
    const length = [5, 10, 20, 50, 100, 200].reduce((best, candidate) =>
      Math.abs(candidate * pixelsPerAngstrom - 84) < Math.abs(best * pixelsPerAngstrom - 84)
        ? candidate
        : best,
    );
    this.scaleBar.style.width = `${(length * pixelsPerAngstrom).toFixed(1)}px`;
    this.scaleBar.textContent = `${length} Å`;
    this.scaleBar.hidden = false;
  }

  projectAll(width, height) {
    const coords = this.coords;
    const cs = Math.cos(this.spin);
    const ss = Math.sin(this.spin);
    const cy = Math.cos(this.rotationY);
    const sy = Math.sin(this.rotationY);
    const cx = Math.cos(this.rotationX);
    const sx = Math.sin(this.rotationX);
    const scale = this.unitScale;
    for (let i = 0; i < this.count; i += 1) {
      // Turn the model about its own flattest axis, then apply the view.
      const x0 = coords[i * 3] * cs - coords[i * 3 + 1] * ss;
      const y0 = coords[i * 3] * ss + coords[i * 3 + 1] * cs;
      const z0 = coords[i * 3 + 2];
      const x1 = x0 * cy + z0 * sy;
      const z1 = -x0 * sy + z0 * cy;
      const y1 = y0 * cx - z1 * sx;
      const z2 = y0 * sx + z1 * cx;
      // Larger z2 is nearer the viewer and is drawn larger.
      const perspective = 2.8 / (2.8 - z2 * 0.58);
      this.sx[i] = width * 0.5 + x1 * scale * perspective;
      this.sy[i] = height * 0.5 - y1 * scale * perspective;
      this.sz[i] = z2;
    }
  }

  // The chain is drawn as a smooth curve through the midpoints between
  // neighboring residues. Each chunk begins and ends on a midpoint, where
  // the curve is locally straight, so chunks meet without notches.
  trace(context, from, to) {
    const { sx, sy, count } = this;
    if (from === 0) context.moveTo(sx[0], sy[0]);
    else context.moveTo((sx[from - 1] + sx[from]) / 2, (sy[from - 1] + sy[from]) / 2);
    for (let i = from; i < to; i += 1) {
      if (i === count - 1) context.lineTo(sx[i], sy[i]);
      else {
        context.quadraticCurveTo(
          sx[i],
          sy[i],
          (sx[i] + sx[i + 1]) / 2,
          (sy[i] + sy[i + 1]) / 2,
        );
      }
    }
  }

  drawStructure() {
    const context = this.context;
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (!context || !width || !height || !this.model) return;
    context.clearRect(0, 0, width, height);

    this.projectAll(width, height);
    const limit = Math.round(this.progress * this.count);
    for (const chunk of this.chunks) {
      let sum = 0;
      for (let i = chunk.start; i < chunk.end; i += 1) sum += this.sz[i];
      chunk.depth = sum / (chunk.end - chunk.start);
    }
    const order = [...this.chunks].sort((a, b) => a.depth - b.depth);
    const unit = this.dpr * Math.min(1, Math.min(width, height) / (560 * this.dpr) + 0.25);
    const active = this.active;

    context.lineJoin = "round";
    for (const chunk of order) {
      if (chunk.start >= limit) continue;
      const end = Math.min(chunk.end, limit);
      const near = Math.max(0, Math.min(1, (chunk.depth + 0.85) / 1.7));
      const lit =
        active === null ||
        (chunk.end > active - this.window && chunk.start < active + this.window);
      const marked = lit && active !== null;
      const lineWidth = (1.3 + near * 2.4) * unit * (marked ? 1.25 : 1);
      // Far chain fades toward black. With a cursor, the stretch around it is
      // drawn at full strength and lifted toward white; the rest recedes.
      const shade = marked ? 1 : (1 - (1 - near) * 0.62) * (lit ? 1 : 0.42);
      const lift = marked ? 0.22 : 0;

      // A black outline under each chunk separates it from the chain behind.
      context.beginPath();
      this.trace(context, chunk.start, end);
      context.lineCap = "butt";
      context.lineWidth = lineWidth + 4.6 * unit;
      context.strokeStyle = "#000000";
      context.stroke();

      context.lineCap = "round";
      context.lineWidth = lineWidth;
      let runStart = chunk.start;
      for (let i = chunk.start + 1; i <= end; i += 1) {
        if (i < end && this.band[i] === this.band[runStart]) continue;
        const [r, g, b] = PLDDT_BANDS[this.band[runStart]].rgb;
        context.strokeStyle = `rgb(${Math.round((r + (255 - r) * lift) * shade)},${Math.round(
          (g + (255 - g) * lift) * shade,
        )},${Math.round((b + (255 - b) * lift) * shade)})`;
        context.beginPath();
        this.trace(context, runStart, i);
        context.stroke();
        runStart = i;
      }
    }

    // A bead marks the growing end of the chain, or the cursor.
    const bead = this.progress < 1 ? limit - 1 : active;
    if (bead !== null && bead >= 0) {
      context.beginPath();
      context.arc(this.sx[bead], this.sy[bead], 4.2 * unit, 0, Math.PI * 2);
      context.fillStyle = "#fff6d6";
      context.strokeStyle = "#000000";
      context.lineWidth = 1.5 * unit;
      context.fill();
      context.stroke();
    }

    if (this.glowContext) {
      this.glowContext.clearRect(0, 0, this.glow.width, this.glow.height);
      this.glowContext.drawImage(this.canvas, 0, 0, this.glow.width, this.glow.height);
    }
  }

  // Lay the chain out in as many lines as it takes to keep the marks legible.
  layoutFrieze() {
    if (!this.frieze) return;
    const dpr = this.dpr;
    const cssWidth = this.frieze.parentElement.getBoundingClientRect().width;
    if (!cssWidth) return;
    const lines = Math.max(1, Math.ceil((this.count * 0.6) / cssWidth));
    const perLine = Math.ceil(this.count / lines);
    const stepX = cssWidth / perLine;
    const stepY = stepX * (lines === 1 ? 2.5 : 1.8);
    const bandHeight = (MAX_SEP - MIN_SEP) * stepY + 6;
    const axisHeight = 22;
    const pitch = bandHeight + axisHeight + (lines > 1 ? 10 : 0);
    const cssHeight = pitch * lines - (lines > 1 ? 10 : 0);
    this.layout = { lines, perLine, stepX, stepY, bandHeight, pitch, cssWidth, cssHeight };

    this.frieze.style.height = `${cssHeight}px`;
    this.frieze.width = Math.round(cssWidth * dpr);
    this.frieze.height = Math.round(cssHeight * dpr);

    // Every mark, drawn once; the visible frieze is copied from this.
    const full = document.createElement("canvas");
    full.width = this.frieze.width;
    full.height = this.frieze.height;
    const context = full.getContext("2d");
    const radius = Math.max(0.7, stepX * 1.1) * dpr;
    for (let pass = 0; pass < 2; pass += 1) {
      // Gray first, so gold sits on top where they overlap.
      context.fillStyle = `rgb(${PLDDT_BANDS[pass === 0 ? 1 : 0].rgb.join(",")})`;
      context.beginPath();
      for (let k = 0; k < this.contactMid.length; k += 1) {
        if (this.contactGold[k] !== pass) continue;
        const mid = this.contactMid[k];
        const line = Math.min(lines - 1, Math.floor(mid / perLine));
        const x = (mid - line * perLine) * stepX * dpr;
        const y =
          (line * pitch + bandHeight - 3 - (this.contactSep[k] - MIN_SEP) * stepY) * dpr;
        context.moveTo(x + radius, y);
        context.arc(x, y, radius, 0, Math.PI * 2);
      }
      context.fill();
    }
    this.friezeFull = full;
  }

  drawFrieze() {
    const context = this.friezeContext;
    const layout = this.layout;
    if (!context || !layout || !this.friezeFull) return;
    const dpr = this.dpr;
    const { lines, perLine, stepX, bandHeight, pitch, cssWidth } = layout;
    const width = this.frieze.width;
    context.clearRect(0, 0, width, this.frieze.height);

    const limit = this.progress * this.count;
    const active = this.active;
    const copy = (fromResidue, toResidue) => {
      for (let line = 0; line < lines; line += 1) {
        const a = Math.max(fromResidue, line * perLine);
        const b = Math.min(toResidue, (line + 1) * perLine);
        if (b <= a) continue;
        const x = Math.round((a - line * perLine) * stepX * dpr);
        const w = Math.round((b - a) * stepX * dpr);
        const y = Math.round(line * pitch * dpr);
        const h = Math.round(bandHeight * dpr);
        if (w > 0) context.drawImage(this.friezeFull, x, y, w, h, x, y, w, h);
      }
    };
    context.globalAlpha = active === null ? 1 : 0.4;
    copy(0, limit);
    context.globalAlpha = 1;
    if (active !== null) {
      const from = Math.max(0, active - this.window);
      const to = Math.min(limit, active + this.window);
      for (let line = 0; line < lines; line += 1) {
        const a = Math.max(from, line * perLine);
        const b = Math.min(to, (line + 1) * perLine);
        if (b <= a) continue;
        context.clearRect(
          Math.round((a - line * perLine) * stepX * dpr),
          Math.round(line * pitch * dpr),
          Math.round((b - a) * stepX * dpr),
          Math.round(bandHeight * dpr),
        );
      }
      copy(from, to);
    }

    // Residue numbers under each line, written as the frieze reaches them.
    context.font = `${11 * dpr}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
    context.textBaseline = "top";
    const every = perLine > 800 ? 500 : 250;
    for (let line = 0; line < lines; line += 1) {
      const first = line * perLine;
      const last = Math.min(this.count, first + perLine);
      const y = (line * pitch + bandHeight + 7) * dpr;
      const marks = [first + 1];
      for (let n = Math.ceil((first + 2) / every) * every; n < last; n += every) marks.push(n);
      if (line === lines - 1) marks.push(this.count);
      for (const number of marks) {
        if (number > limit + 1) continue;
        const x = (number - 1 - first) * stepX * dpr;
        const edge = x < 30 * dpr ? "left" : x > (cssWidth - 30) * dpr ? "right" : "center";
        context.textAlign = edge;
        context.fillStyle = "#a39c8a";
        context.fillText(number.toLocaleString("en-US"), edge === "left" ? 0 : edge === "right" ? width : x, y);
      }
      if (active !== null && active >= first && active < last) {
        const x = (active - first) * stepX * dpr;
        context.fillStyle = "#f2cf63";
        context.fillRect(x - dpr / 2, (line * pitch + bandHeight) * dpr, dpr, 5 * dpr);
      }
    }
  }
}

// The chain draws itself on a first visit and on reload. Coming back from
// another page of the site, or with "#notrace" in the address, it is already
// drawn.
function arrivedFromThisSite() {
  if (location.hash === "#notrace") return true;
  const [entry] = performance.getEntriesByType("navigation");
  if (entry?.type === "reload") return false;
  if (entry?.type === "back_forward") return true;
  try {
    return new URL(document.referrer).origin === location.origin;
  } catch {
    return false;
  }
}

// The shift, in residues, at which a per-residue profile best matches itself.
function repeatPeriod(profile) {
  const count = profile.length;
  let mean = 0;
  for (const value of profile) mean += value / count;
  let zero = 0;
  for (const value of profile) zero += (value - mean) ** 2;
  if (!zero) return null;
  let best = null;
  let bestValue = 0.5; // weaker matches than this are reported as no repeat
  for (let lag = 12; lag <= Math.min(400, count >> 2); lag += 1) {
    let sum = 0;
    for (let i = 0; i + lag < count; i += 1) sum += (profile[i] - mean) * (profile[i + lag] - mean);
    const value = sum / zero;
    if (value > bestValue) {
      bestValue = value;
      best = lag;
    }
  }
  return best;
}

// Rotate the coordinates so the model's longest direction is x and its
// flattest direction is z. A ring or a sheet then faces the viewer.
function alignToPrincipalAxes(points) {
  const count = points.length;
  const mean = [0, 0, 0];
  for (const point of points) for (let k = 0; k < 3; k += 1) mean[k] += point[k] / count;
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const point of points) {
    for (let a = 0; a < 3; a += 1) {
      for (let b = 0; b < 3; b += 1) {
        cov[a][b] += ((point[a] - mean[a]) * (point[b] - mean[b])) / count;
      }
    }
  }
  const leading = (matrix) => {
    let v = [0.577, 0.577, 0.577];
    let value = 0;
    for (let step = 0; step < 80; step += 1) {
      const next = matrix.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
      value = Math.hypot(...next) || 1;
      v = next.map((x) => x / value);
    }
    return [v, value];
  };
  const [first, value] = leading(cov);
  const deflated = cov.map((row, a) => row.map((x, b) => x - value * first[a] * first[b]));
  let [second] = leading(deflated);
  const along = second[0] * first[0] + second[1] * first[1] + second[2] * first[2];
  second = second.map((x, k) => x - along * first[k]);
  const norm = Math.hypot(...second) || 1;
  second = second.map((x) => x / norm);
  const third = [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
  const coords = new Float32Array(count * 3);
  points.forEach((point, i) => {
    const d = [point[0] - mean[0], point[1] - mean[1], point[2] - mean[2]];
    coords[i * 3] = d[0] * first[0] + d[1] * first[1] + d[2] * first[2];
    coords[i * 3 + 1] = d[0] * second[0] + d[1] * second[1] + d[2] * second[2];
    coords[i * 3 + 2] = d[0] * third[0] + d[1] * third[1] + d[2] * third[2];
  });
  return coords;
}

class PublicationFeed {
  constructor(root) {
    this.root = root;
    this.records = [];
    this.query = "";
    this.list = $("#paper-list", root);
    this.count = $("#paper-count", root);
    this.years = $("#year-index", root);
    $("#paper-query", root)?.addEventListener("input", (event) => {
      this.query = event.target.value.trim().toLocaleLowerCase();
      this.render();
    });
    this.load();
  }

  async load() {
    try {
      const response = await fetch("/data/scholar.json");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      this.records = data.publications || [];
      this.renderSource(data);
      this.render();
    } catch (error) {
      this.list.replaceChildren(this.errorElement());
      console.warn("Papers:", error);
    }
  }

  renderSource(data) {
    const updated = $("#scholar-updated", this.root);
    const fetched = new Date(data.source?.fetchedAt);
    if (updated && !Number.isNaN(fetched.getTime())) {
      updated.textContent = `Last refreshed ${fetched.toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      })}.`;
    }
  }

  matches(record) {
    if (!this.query) return true;
    return [record.title, record.authors, record.venue, record.year]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase()
      .includes(this.query);
  }

  render() {
    const filtered = this.records.filter((record) => this.matches(record));
    const featured = this.query
      ? []
      : filtered
          .filter((record) => FEATURED_PAPERS.has(record.id))
          .sort((a, b) => FEATURED_PAPERS.get(a.id).rank - FEATURED_PAPERS.get(b.id).rank);
    const rest = filtered
      .filter((record) => !featured.includes(record))
      .sort(
        (a, b) =>
          (b.year || 0) - (a.year || 0) ||
          (b.citations || 0) - (a.citations || 0) ||
          a.title.localeCompare(b.title),
      );

    const groups = [];
    if (featured.length) groups.push(this.groupElement("Selected", featured));
    const byYear = new Map();
    for (const record of rest) {
      const year = record.year || "Undated";
      if (!byYear.has(year)) byYear.set(year, []);
      byYear.get(year).push(record);
    }
    for (const [year, records] of byYear) {
      groups.push(this.groupElement(String(year), records));
    }
    this.list.replaceChildren(...groups);
    this.years?.replaceChildren(
      ...groups.map((group) => {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = `#${group.id}`;
        link.textContent = group.dataset.heading;
        const count = document.createElement("span");
        count.textContent = group.dataset.count;
        item.append(link, count);
        return item;
      }),
    );

    const total = filtered.length;
    if (this.count) {
      if (!this.query) this.count.textContent = plural(total, "record");
      else if (total) this.count.textContent = `${total} of ${this.records.length} match`;
      else this.count.textContent = "No papers match. Try a shorter search.";
    }
  }

  groupElement(heading, records) {
    const section = document.createElement("section");
    section.className = "paper-group";
    section.id = `papers-${heading.toLowerCase()}`;
    section.dataset.heading = heading;
    section.dataset.count = String(records.length);
    const title = document.createElement("h2");
    title.textContent = heading;
    section.append(title, ...records.map((record) => this.paperElement(record)));
    return section;
  }

  paperElement(record) {
    const article = document.createElement("article");
    article.className = "paper";

    const title = document.createElement("a");
    title.href = record.scholarUrl || PROFILE_URL;
    title.target = "_blank";
    title.rel = "noopener";
    title.textContent = record.title;
    const heading = document.createElement("h3");
    heading.className = "paper-title";
    heading.append(title);
    article.append(heading);

    if (record.authors) {
      const authors = document.createElement("p");
      authors.className = "paper-authors";
      this.appendAuthors(authors, record.authors, record.id);
      if (record.id === GAIA_PAPER_ID) authors.append(" (* equal contribution)");
      article.append(authors);
    }

    const meta = document.createElement("p");
    meta.className = "paper-meta";
    if (record.venue) meta.append(record.venue);
    const citations = record.citations || 0;
    if (citations > 0 && record.citedByUrl) {
      const cites = document.createElement("a");
      cites.href = record.citedByUrl;
      cites.target = "_blank";
      cites.rel = "noopener";
      cites.textContent = `Cited by ${citations.toLocaleString("en-US")}`;
      meta.append(cites);
    }
    if (meta.childNodes.length) article.append(meta);
    return article;
  }

  appendAuthors(element, authorText, recordId) {
    const isGaia = recordId === GAIA_PAPER_ID;
    const namePattern = isGaia
      ? /\b(?:N Jha|J Kravitz|(?:JA|J)\s+West[-\u2010]Roberts)\b/g
      : /\b(?:JA|J)\s+West[-\u2010]Roberts\b/g;
    let cursor = 0;
    let jacobFound = false;
    for (const match of authorText.matchAll(namePattern)) {
      element.append(authorText.slice(cursor, match.index));
      const isJacob = /^(?:JA|J)\s+West[-\u2010]Roberts$/.test(match[0]);
      jacobFound ||= isJacob;
      if (isJacob) {
        const name = document.createElement("strong");
        name.textContent = match[0];
        element.append(name);
      } else {
        element.append(match[0]);
      }
      if (isGaia) element.append("*");
      cursor = match.index + match[0].length;
    }
    element.append(authorText.slice(cursor));
    if (!jacobFound) {
      element.append(" ");
      const name = document.createElement("strong");
      name.textContent = "Jacob West-Roberts";
      element.append(name);
    }
  }

  errorElement() {
    const paragraph = document.createElement("p");
    paragraph.className = "noscript-note";
    paragraph.append("The paper list did not load. ");
    const link = document.createElement("a");
    link.href = PROFILE_URL;
    link.textContent = "Google Scholar has the full list.";
    paragraph.append(link);
    return paragraph;
  }
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

if ($("#structure-canvas")) new ProteinFigure($("#structure-canvas"));
if ($("#papers-page")) new PublicationFeed($("#papers-page"));
const year = $("#current-year");
if (year) year.textContent = String(new Date().getFullYear());
