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

class StructureViewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.loading = $("#structure-loading");
    this.model = null;
    this.rotationX = -0.5;
    this.rotationY = 0.3;
    this.spin = 0;
    this.dragging = false;
    this.dragOrigin = null;
    this.visible = true;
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
    this.visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        this.visible = entry.isIntersecting;
        this.updateAnimation();
      },
      { threshold: 0.05 },
    );
    this.visibilityObserver.observe(canvas);
    this.load();
  }

  get staticMode() {
    return this.mobileQuery.matches || this.reducedQuery.matches || this.lowPower;
  }

  async load() {
    try {
      const response = await fetch(STRUCTURE_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.model = await response.json();
      this.prepare();
      this.loading.hidden = true;
      this.resize();
      this.updateAnimation();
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
    this.band = new Uint8Array(count);
    for (let i = 0; i < count; i += 1) {
      this.band[i] = PLDDT_BANDS.findIndex((band) => points[i][3] >= band.min);
    }
    this.sx = new Float32Array(count);
    this.sy = new Float32Array(count);
    this.sz = new Float32Array(count);
    this.chunks = [];
    for (let start = 0; start < count; start += CHUNK) {
      this.chunks.push({ start, end: Math.min(start + CHUNK, count), depth: 0 });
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
  }

  bind() {
    this.canvas.addEventListener("pointerdown", (event) => {
      this.dragging = true;
      this.dragOrigin = {
        x: event.clientX,
        y: event.clientY,
        rx: this.rotationX,
        ry: this.rotationY,
      };
      this.canvas.setPointerCapture(event.pointerId);
    });

    this.canvas.addEventListener("pointermove", (event) => {
      if (!this.dragging || !this.dragOrigin) return;
      this.rotationY =
        this.dragOrigin.ry + (event.clientX - this.dragOrigin.x) * 0.009;
      this.rotationX =
        this.dragOrigin.rx + (event.clientY - this.dragOrigin.y) * 0.009;
      this.draw();
    });

    const finish = (event) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.dragOrigin = null;
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
    };
    this.canvas.addEventListener("pointerup", finish);
    this.canvas.addEventListener("pointercancel", finish);

    this.canvas.addEventListener("keydown", (event) => {
      const step = 0.09;
      if (event.key === "ArrowLeft") this.rotationY -= step;
      else if (event.key === "ArrowRight") this.rotationY += step;
      else if (event.key === "ArrowUp") this.rotationX -= step;
      else if (event.key === "ArrowDown") this.rotationX += step;
      else return;
      event.preventDefault();
      this.draw();
    });

    const onChange = () => {
      this.resize();
      this.updateAnimation();
    };
    this.mobileQuery.addEventListener("change", onChange);
    this.reducedQuery.addEventListener("change", onChange);
    document.addEventListener("visibilitychange", () => this.updateAnimation());
  }

  updateAnimation() {
    const shouldAnimate =
      this.model && !this.staticMode && this.visible && !document.hidden;
    if (!shouldAnimate && this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    } else if (shouldAnimate && !this.frame) {
      this.lastFrame = 0;
      this.frame = requestAnimationFrame((time) => this.animate(time));
    }
    if (this.model) this.draw();
  }

  animate(time) {
    this.frame = null;
    if (this.staticMode || !this.visible || document.hidden || !this.model) {
      return;
    }
    const elapsed = this.lastFrame ? time - this.lastFrame : 0;
    if (!this.lastFrame) this.lastFrame = time;
    if (elapsed >= 1000 / 30) {
      // One turn takes a little under two minutes; a drag pauses it.
      if (!this.dragging) this.spin += 0.00006 * Math.min(elapsed, 100);
      this.lastFrame = time;
      this.draw();
    }
    this.frame = requestAnimationFrame((nextTime) => this.animate(nextTime));
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(240, Math.round(rect.width * dpr));
    const height = Math.max(240, Math.round(rect.height * dpr));
    this.dpr = dpr;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.draw();
  }

  projectAll(width, height) {
    const coords = this.coords;
    const cs = Math.cos(this.spin);
    const ss = Math.sin(this.spin);
    const cy = Math.cos(this.rotationY);
    const sy = Math.sin(this.rotationY);
    const cx = Math.cos(this.rotationX);
    const sx = Math.sin(this.rotationX);
    const scale = Math.min(width, height) * 0.47;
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

  draw() {
    const context = this.context;
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (!context || !width || !height) return;
    context.clearRect(0, 0, width, height);
    if (!this.model) return;

    this.projectAll(width, height);
    for (const chunk of this.chunks) {
      let sum = 0;
      for (let i = chunk.start; i < chunk.end; i += 1) sum += this.sz[i];
      chunk.depth = sum / (chunk.end - chunk.start);
    }
    const order = [...this.chunks].sort((a, b) => a.depth - b.depth);
    const unit = (this.dpr || 1) * Math.min(1, Math.min(width, height) / (560 * (this.dpr || 1)) + 0.25);

    context.lineJoin = "round";
    for (const chunk of order) {
      const near = Math.max(0, Math.min(1, (chunk.depth + 0.85) / 1.7));
      const lineWidth = (1.3 + near * 2.3) * unit;
      const fade = (1 - near) * 0.6;

      // A black outline under each chunk separates it from the chain behind.
      context.beginPath();
      this.trace(context, chunk.start, chunk.end);
      context.lineCap = "butt";
      context.lineWidth = lineWidth + 4.6 * unit;
      context.strokeStyle = "#000000";
      context.stroke();

      context.lineCap = "round";
      context.lineWidth = lineWidth;
      let runStart = chunk.start;
      for (let i = chunk.start + 1; i <= chunk.end; i += 1) {
        if (i < chunk.end && this.band[i] === this.band[runStart]) continue;
        const [r, g, b] = PLDDT_BANDS[this.band[runStart]].rgb;
        context.strokeStyle = `rgb(${Math.round(r * (1 - fade))},${Math.round(
          g * (1 - fade),
        )},${Math.round(b * (1 - fade))})`;
        context.beginPath();
        this.trace(context, runStart, i);
        context.stroke();
        runStart = i;
      }
    }
  }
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

if ($("#structure-canvas")) new StructureViewer($("#structure-canvas"));
if ($("#papers-page")) new PublicationFeed($("#papers-page"));
const year = $("#current-year");
if (year) year.textContent = String(new Date().getFullYear());
