import fs from 'node:fs/promises';
import path from 'node:path';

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
  }

  async init() {
    try {
      const mod = await import('sharp');
      this.sharp = mod.default;
      await fs.mkdir(this.dir, { recursive: true });
      this.available = true;
      console.log(`[thumbs] sharp ${this.sharp.versions?.sharp || ''} ready`);
    } catch (err) {
      console.warn('[thumbs] sharp is not available; images will fall back to originals:', err.message);
      this.available = false;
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

  async ensure(file, width = 480) {
    if (!file || file.missing || file.kind !== 'image') return null;
    if (!ALLOWED_WIDTHS.has(width)) width = 480;
    if (!this.available) return null;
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
