import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ALLOWED_WIDTHS = new Set([480, 1600]);

class TaskQueue {
  constructor(concurrency = 2) {
    this.concurrency = concurrency;
    this.active = 0;
    this.queue = [];
  }

  run(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.pump();
    });
  }

  pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const job = this.queue.shift();
      this.active++;
      Promise.resolve()
        .then(job.task)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
}

export class Thumbs {
  constructor({ store, dir, root }) {
    this.store = store;
    this.dir = dir;
    this.root = root;
    this.sharp = null;
    this.queue = new TaskQueue(2);
    this.inflight = new Map();
    this.available = false;
    this.pdfjs = null;
    this.canvas = null;
    this.pdfAvailable = false;
    this.standardFontDataUrl = null;
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    try {
      const mod = await import('sharp');
      this.sharp = mod.default;
      this.available = true;
      console.log(`[thumbs] sharp ${this.sharp.versions?.sharp || ''} ready`);
    } catch (err) {
      console.warn('[thumbs] sharp is not available; images will fall back to originals:', err.message);
      this.available = false;
    }

    try {
      const canvas = await import('@napi-rs/canvas');
      globalThis.DOMMatrix ??= canvas.DOMMatrix;
      globalThis.ImageData ??= canvas.ImageData;
      globalThis.Path2D ??= canvas.Path2D;
      this.canvas = canvas;
      this.pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
      this.standardFontDataUrl = path.join(
        path.dirname(require.resolve('pdfjs-dist/package.json')),
        'standard_fonts',
      ) + path.sep;
      this.pdfAvailable = Boolean(this.sharp);
      if (this.pdfAvailable) console.log('[thumbs] PDF first-page renderer ready');
    } catch (err) {
      console.warn('[thumbs] PDF thumbnails are unavailable:', err.message);
      this.pdfAvailable = false;
    }
  }

  cacheName(file, width) {
    return `${file.id}_${file.mtime}_${width}.webp`;
  }

  absolutePath(file) {
    const abs = path.resolve(this.root, file.path);
    const rel = path.relative(this.root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return abs;
  }

  async renderPdfFirstPage(abs, width) {
    const { createCanvas } = this.canvas;
    class NapiCanvasFactory {
      create(canvasWidth, canvasHeight) {
        const canvas = createCanvas(canvasWidth, canvasHeight);
        return { canvas, context: canvas.getContext('2d') };
      }
      reset(target, canvasWidth, canvasHeight) {
        target.canvas.width = canvasWidth;
        target.canvas.height = canvasHeight;
      }
      destroy(target) {
        try {
          target.canvas.width = 0;
          target.canvas.height = 0;
        } catch {
          // @napi-rs/canvas may keep an exclusive reference; GC handles it.
        }
      }
    }

    const data = new Uint8Array(await fs.readFile(abs));
    const doc = await this.pdfjs.getDocument({
      data,
      canvasFactory: new NapiCanvasFactory(),
      isEvalSupported: false,
      useSystemFonts: false,
      standardFontDataUrl: this.standardFontDataUrl,
      verbosity: 0,
    }).promise;
    try {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      let scale = Math.min(3, Math.max(0.5, (width * 1.4) / base.width));
      let viewport = page.getViewport({ scale });
      const maxPixels = 12_000_000;
      if (viewport.width * viewport.height > maxPixels) {
        scale *= Math.sqrt(maxPixels / (viewport.width * viewport.height));
        viewport = page.getViewport({ scale });
      }
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      return canvas.toBuffer('image/png');
    } finally {
      await doc.destroy().catch(() => {});
    }
  }

  async ensure(file, width = 480) {
    if (!file || file.missing) return null;
    if (file.kind !== 'image' && file.kind !== 'pdf') return null;
    if (!ALLOWED_WIDTHS.has(width)) width = 480;
    if (!this.available) return null;
    if (file.kind === 'pdf' && !this.pdfAvailable) return null;
    if (file.thumbError && file.thumbError === file.mtime) return null;

    const dest = path.join(this.dir, this.cacheName(file, width));
    try {
      const st = await fs.stat(dest);
      if (st.size > 0) return dest;
    } catch {
      // generate below
    }

    const key = `${file.id}:${file.mtime}:${width}`;
    if (this.inflight.has(key)) return this.inflight.get(key);

    const job = this.queue.run(async () => {
      try {
        await fs.mkdir(this.dir, { recursive: true });
        try {
          const st = await fs.stat(dest);
          if (st.size > 0) return dest;
        } catch {
          // keep going
        }
        const abs = this.absolutePath(file);
        if (!abs) return null;
        const tmp = `${dest}.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        try {
          if (file.kind === 'pdf') {
            const firstPage = await this.renderPdfFirstPage(abs, width);
            await this.sharp(firstPage)
              .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
              .webp({ quality: width <= 480 ? 78 : 84, effort: 4 })
              .toFile(tmp);
          } else {
            const pipeline = this.sharp(abs, { failOn: 'none', animated: false }).rotate();
            const meta = await pipeline.metadata().catch(() => null);
            if (meta) {
              let w = meta.width || null;
              let h = meta.height || null;
              if (w && h && meta.orientation >= 5 && meta.orientation <= 8) [w, h] = [h, w];
              if (w && h && (file.width !== w || file.height !== h)) {
                file.width = w;
                file.height = h;
                this.store.scheduleSave();
              }
            }
            await pipeline
              .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
              .webp({ quality: width <= 480 ? 78 : 84, effort: 4 })
              .toFile(tmp);
          }
          await fs.rename(tmp, dest);
          return dest;
        } catch (err) {
          try { await fs.unlink(tmp); } catch { /* ignore */ }
          console.warn(`[thumbs] could not render "${file.path}": ${err.message}`);
          if (file.thumbError !== file.mtime) {
            file.thumbError = file.mtime;
            this.store.scheduleSave();
          }
          return null;
        }
      } finally {
        this.inflight.delete(key);
      }
    });

    this.inflight.set(key, job);
    return job;
  }

  async cleanup() {
    let names;
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return { removed: 0 };
    }
    const now = Date.now();
    let removed = 0;
    for (const name of names) {
      const full = path.join(this.dir, name);
      const m = /^(f_[a-f0-9]+)_(\d+)_(\d+)\.webp$/.exec(name);
      try {
        if (!m) {
          const st = await fs.stat(full);
          if (now - st.mtimeMs > 60 * 60 * 1000) {
            await fs.unlink(full);
            removed++;
          }
          continue;
        }
        const [, id, version] = m;
        const file = this.store.getFile(id);
        if (!file) {
          await fs.unlink(full);
          removed++;
          continue;
        }
        if (String(file.mtime) !== version) {
          const st = await fs.stat(full);
          if (now - st.mtimeMs > 24 * 60 * 60 * 1000) {
            await fs.unlink(full);
            removed++;
          }
        }
      } catch {
        // ignore individual cleanup errors
      }
    }
    return { removed };
  }

  async clear() {
    try {
      const names = await fs.readdir(this.dir);
      let removed = 0;
      for (const name of names) {
        try {
          await fs.unlink(path.join(this.dir, name));
          removed++;
        } catch {
          // ignore
        }
      }
      return { removed };
    } catch {
      return { removed: 0 };
    }
  }
}
