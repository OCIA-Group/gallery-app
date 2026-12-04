import fs from 'node:fs/promises';
import path from 'node:path';
import {
  extOf, fileFolder, hashFile, kindFor, toPosix,
} from './util.js';

const IGNORED_DIRS = new Set([
  'node_modules', '$RECYCLE.BIN', 'System Volume Information', '@eaDir', '__MACOSX',
]);
const IGNORED_FILES = new Set([
  'thumbs.db', 'ehthumbs.db', 'desktop.ini', '.ds_store',
  'start-gallery.bat', 'start gallery.bat',
]);

export class Scanner {
  constructor({ root, appDir, excludeDirs = [], store, onFinish }) {
    this.root = path.resolve(root);
    this.appDir = path.resolve(appDir);
    this.excludeDirs = new Set(excludeDirs.map((dir) => path.resolve(dir)));
    this.store = store;
    this.onFinish = onFinish;
    this.running = null;
    this.status = {
      running: false,
      reason: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      scanned: 0,
      indexed: 0,
      added: 0,
      updated: 0,
      moved: 0,
      missing: 0,
      hashed: 0,
      error: null,
      watching: false,
    };
  }

  async scan(reason = 'manual') {
    if (this.running) return this.running;
    this.running = this.run(reason).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async run(reason) {
    const startedAt = Date.now();
    Object.assign(this.status, {
      running: true,
      reason,
      startedAt,
      finishedAt: null,
      durationMs: null,
      scanned: 0,
      indexed: 0,
      added: 0,
      updated: 0,
      moved: 0,
      missing: 0,
      hashed: 0,
      error: null,
    });

    try {
      const found = new Map();
      const directories = new Set();
      await this.walk(this.root, found, directories);
      this.status.scanned = found.size;
      this.status.indexed = found.size;
      this.status.directories = directories.size;
      this.store.db.meta.directories = [...directories].sort();

      const existing = this.store.files;
      const byPath = new Map();
      for (const file of Object.values(existing)) byPath.set(file.path, file);

      const seen = new Set();
      const newCandidates = [];
      let added = 0;
      let updated = 0;
      let hashed = 0;

      const applyInfo = (file, info) => {
        let changed = false;
        if (file.size !== info.size || file.mtime !== info.mtime) {
          file.size = info.size;
          file.mtime = info.mtime;
          file.thumbError = null;
          changed = true;
        }
        if (file.name !== info.name) { file.name = info.name; changed = true; }
        if (file.folder !== info.folder) { file.folder = info.folder; changed = true; }
        if (file.ext !== info.ext) { file.ext = info.ext; changed = true; }
        if (file.kind !== info.kind) { file.kind = info.kind; changed = true; }
        if (file.ctime !== info.ctime) { file.ctime = info.ctime; changed = true; }
        if (file.hash !== info.hash) { file.hash = info.hash; changed = true; }
        if (file.missing) { file.missing = false; changed = true; }
        return changed;
      };

      for (const info of found.values()) {
        const prev = byPath.get(info.rel);
        const needsHash = !prev || !prev.hash || prev.size !== info.size || prev.mtime !== info.mtime;
        if (needsHash) {
          try {
            info.hash = await hashFile(path.join(this.root, info.rel));
            hashed++;
          } catch (err) {
            info.hash = '';
            console.warn(`[scan] could not hash "${info.rel}": ${err.message}`);
          }
        } else {
          info.hash = prev.hash;
        }
        if (prev) {
          seen.add(prev.id);
          if (applyInfo(prev, info)) updated++;
        } else {
          newCandidates.push(info);
        }
      }

      // Files whose old path vanished are candidates for move/rename detection.
      const missingBySignature = new Map();
      for (const file of Object.values(existing)) {
        if (seen.has(file.id)) continue;
        if (byPath.get(file.path) !== file) continue;
        if (found.has(file.path)) continue;
        const key = `${file.size}:${file.mtime}`;
        if (!missingBySignature.has(key)) missingBySignature.set(key, []);
        missingBySignature.get(key).push(file);
      }

      let moved = 0;
      for (const info of newCandidates) {
        const key = `${info.size}:${info.mtime}`;
        const candidates = missingBySignature.get(key);
        if (candidates && candidates.length === 1) {
          const file = candidates.pop();
          file.path = info.rel;
          file.name = info.name;
          file.folder = info.folder;
          file.ext = info.ext;
          file.kind = info.kind;
          file.size = info.size;
          file.mtime = info.mtime;
          file.ctime = info.ctime;
          file.hash = info.hash || file.hash;
          file.missing = false;
          file.thumbError = null;
          seen.add(file.id);
          moved++;
        } else {
          // An upload may have registered this path while the scan was running.
          const raced = this.store.getFileByPath(info.rel);
          if (raced) {
            seen.add(raced.id);
            if (applyInfo(raced, info)) updated++;
          } else {
            const file = this.store.createFile({
              path: info.rel,
              name: info.name,
              folder: info.folder,
              ext: info.ext,
              kind: info.kind,
              size: info.size,
              mtime: info.mtime,
              ctime: info.ctime,
              hash: info.hash,
            });
            seen.add(file.id);
            added++;
          }
        }
      }

      let newlyMissing = 0;
      for (const file of Object.values(existing)) {
        if (seen.has(file.id)) continue;
        // A file registered during this scan (for example by an upload) was not
        // part of the walk and must not be marked missing.
        if (file.addedAt >= startedAt) continue;
        if (!file.missing) {
          file.missing = true;
          newlyMissing++;
        }
      }

      this.status.added = added;
      this.status.updated = updated;
      this.status.moved = moved;
      this.status.missing = newlyMissing;
      this.status.hashed = hashed;
      this.store.db.meta.lastScan = Date.now();
      this.store.scheduleSave();
      await this.store.flush();

      this.status.finishedAt = Date.now();
      this.status.durationMs = this.status.finishedAt - startedAt;
      this.status.running = false;
      if (typeof this.onFinish === 'function') {
        try {
          await this.onFinish(this.status);
        } catch (err) {
          console.error('[scan] post-scan task failed:', err);
        }
      }
      return this.status;
    } catch (err) {
      console.error('[scan] failed:', err);
      this.status.error = err.message || String(err);
      this.status.running = false;
      this.status.finishedAt = Date.now();
      this.status.durationMs = this.status.finishedAt - startedAt;
      throw err;
    }
  }

  async walk(dir, found, directories) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'EPERM' || err.code === 'EACCES') return;
      throw err;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (full === this.appDir) continue;
        if (this.excludeDirs.has(full)) continue;
        if (entry.name.startsWith('.')) continue;
        if (IGNORED_DIRS.has(entry.name)) continue;
        directories.add(toPosix(path.relative(this.root, full)));
        await this.walk(full, found, directories);
        continue;
      }
      if (!entry.isFile()) continue;
      const lowerName = entry.name.toLowerCase();
      if (IGNORED_FILES.has(lowerName)) continue;
      if (entry.name.startsWith('~$')) continue;
      if (/\.(tmp|temp|part|crdownload|download)$/.test(lowerName)) continue;

      let stat;
      try {
        stat = await fs.stat(full);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size === 0) continue;

      const rel = toPosix(path.relative(this.root, full));
      const ext = extOf(entry.name);
      found.set(rel, {
        rel,
        name: entry.name,
        folder: fileFolder(rel),
        ext,
        kind: kindFor(ext),
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        ctime: Math.floor(stat.birthtimeMs || stat.ctimeMs),
      });
      this.status.scanned = found.size;
    }
  }
}
