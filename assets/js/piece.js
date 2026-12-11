// Small things the art pages share: a line of status, the shape kept in the page
// address, saving a picture, and recording a short film.

/** Returns say(html, seconds): show a line of status, then clear it. Zero seconds keeps it. */
export function announcer(element) {
  let timer = null;
  return (html, seconds = 6) => {
    element.innerHTML = html;
    clearTimeout(timer);
    if (seconds) timer = setTimeout(() => { element.textContent = ''; }, seconds * 1000);
  };
}

/**
 * Read `#a=1,2&b=3&flag` from the page address.
 * @param {Record<string, string>} keys      long name -> short key
 * @param {Record<string, number|number[]>} defaults   gives the expected length of each value
 */
export function readAddress(keys, defaults) {
  const found = {};
  const flags = new Set();
  for (const part of location.hash.slice(1).split('&')) {
    if (!part) continue;
    const [key, value] = part.split('=');
    if (value === undefined) { flags.add(key); continue; }
    if (value === '') { const empty = Object.keys(keys).find((k) => keys[k] === key); if (empty && Array.isArray(defaults[empty])) found[empty] = []; continue; }
    const name = Object.keys(keys).find((k) => keys[k] === key);
    if (!name) continue;
    const numbers = value.split(',').map(Number);
    if (numbers.some((x) => !Number.isFinite(x))) continue;
    // A default that is an empty list stands for a list of any length.
    const list = Array.isArray(defaults[name]);
    const expected = list ? defaults[name].length : 1;
    if (expected > 0 && numbers.length !== expected) continue;
    found[name] = list ? numbers : numbers[0];
  }
  return { found, flags };
}

/** Returns write(params): put the shape into the page address, a moment after the last change. */
export function addressWriter(keys, flags = () => []) {
  let timer = null;
  const text = (value) => (Array.isArray(value) ? value.map((x) => +(+x).toFixed(4)).join(',') : +(+value).toFixed(4));
  const write = (params) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const parts = Object.entries(keys).map(([name, key]) => `${key}=${text(params[name])}`);
      history.replaceState(null, '', `#${[...parts, ...flags()].join('&')}`);
    }, 400);
  };
  write.settled = () => new Promise((resolve) => setTimeout(resolve, 450));
  return write;
}

export function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Save the canvas as a PNG. Call right after drawing a frame. */
export function savePicture(canvas, name) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (blob) download(blob, name);
      resolve(!!blob);
    }, 'image/png');
  });
}

export async function copyAddress(say) {
  try {
    await navigator.clipboard.writeText(location.href);
    say('Link copied. It opens this shape.');
  } catch {
    say('Copy the address from the browser’s address bar; it holds this shape.');
  }
}

/** Records the canvas to a video file. */
export class Film {
  constructor(canvas, { fps = 30, megabits = 18 } = {}) {
    this.canvas = canvas;
    this.fps = fps;
    this.megabits = megabits;
    this.recorder = null;
  }

  static get possible() {
    return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  }

  get rolling() {
    return !!this.recorder;
  }

  start() {
    const type = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
      .find((t) => MediaRecorder.isTypeSupported(t));
    this.type = type || 'video/webm';
    this.chunks = [];
    this.recorder = new MediaRecorder(this.canvas.captureStream(this.fps), {
      mimeType: type, videoBitsPerSecond: this.megabits * 1e6,
    });
    this.recorder.ondataavailable = (event) => { if (event.data.size) this.chunks.push(event.data); };
    this.recorder.start();
  }

  /** Stop and save. Resolves with the file name. */
  stop(stem) {
    return new Promise((resolve) => {
      const recorder = this.recorder;
      this.recorder = null;
      recorder.onstop = () => {
        const name = `${stem}.${this.type.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
        download(new Blob(this.chunks, { type: this.type.split(';')[0] }), name);
        recorder.stream.getTracks().forEach((track) => track.stop());
        resolve(name);
      };
      recorder.stop();
    });
  }
}

/** Does this visitor ask for less motion? */
export const prefersStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
