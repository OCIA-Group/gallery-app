import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HttpError, colorForTag, makeId, normalizeTagName, fold, naturalCompare, hash32,
} from './util.js';
import {
  hashPassword, verifyPassword, newSessionSecret,
} from './auth.js';

const DB_VERSION = 1;
const RECENT_WINDOW = 7 * 24 * 60 * 60 * 1000;

export function emptyDb() {
  return {
    version: DB_VERSION,
    createdAt: Date.now(),
    tags: [],
    files: {},
    users: [],
    favorites: {},
    meta: { lastScan: null, directories: [], authSecret: null },
  };
}

function cleanUser(u) {
  return {
    id: String(u.id),
    name: String(u.name || '').trim().slice(0, 60),
    salt: String(u.salt || ''),
    passwordHash: String(u.passwordHash || ''),
    isAdmin: Boolean(u.isAdmin),
    createdAt: Number(u.createdAt) || Date.now(),
    lastLoginAt: Number(u.lastLoginAt) || null,
    tokenVersion: Math.max(1, Number(u.tokenVersion) || 1),
  };
}

function cleanFavorites(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [userId, map] of Object.entries(raw)) {
    if (!map || typeof map !== 'object') continue;
    const entries = Object.entries(map).filter(([, value]) => value);
    if (entries.length) out[userId] = Object.fromEntries(entries);
  }
  return out;
}

function cleanUserName(name) {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new HttpError(400, 'Name cannot be empty.');
  if (clean.length > 40) throw new HttpError(400, 'Name is too long (max 40 characters).');
  return clean;
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new HttpError(400, 'Password must be at least 8 characters.');
  }
  if (password.length > 200) throw new HttpError(400, 'Password is too long.');
  return password;
}

function cleanTag(t) {
  return {
    id: String(t.id),
    name: normalizeTagName(t.name) || 'tag',
    color: /^#[0-9a-f]{6}$/i.test(String(t.color)) ? String(t.color) : colorForTag(String(t.name)),
    createdAt: Number(t.createdAt) || Date.now(),
    lastUsedAt: Number(t.lastUsedAt) || null,
  };
}

function cleanFile(f) {
  const now = Date.now();
  return {
    id: String(f.id),
    path: String(f.path || '').replace(/\\/g, '/'),
    name: String(f.name || ''),
    folder: String(f.folder || '').replace(/\\/g, '/'),
    ext: String(f.ext || ''),
    kind: String(f.kind || 'other'),
    size: Number(f.size) || 0,
    mtime: Number(f.mtime) || 0,
    ctime: Number(f.ctime) || 0,
    width: Number(f.width) || null,
    height: Number(f.height) || null,
    duration: Number(f.duration) || null,
    description: String(f.description || ''),
    rating: Math.max(0, Math.min(5, Number(f.rating) || 0)),
    favorite: Boolean(f.favorite),
    tags: Array.isArray(f.tags) ? [...new Set(f.tags.map(String))] : [],
    addedAt: Number(f.addedAt) || now,
    missing: Boolean(f.missing),
    thumbError: f.thumbError === undefined ? null : f.thumbError,
    hash: /^[a-f0-9]{64}$/i.test(String(f.hash || '')) ? String(f.hash).toLowerCase() : '',
  };
}

export class Store {
  constructor(dataFile) {
    this.dataFile = dataFile;
    this.db = emptyDb();
    this.timer = null;
    this.saving = Promise.resolve();
  }

  async load() {
    await fs.mkdir(path.dirname(this.dataFile), { recursive: true });
    try {
      const raw = await fs.readFile(this.dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      const db = emptyDb();
      db.createdAt = Number(parsed.createdAt) || db.createdAt;
      db.tags = Array.isArray(parsed.tags) ? parsed.tags.map(cleanTag) : [];
      const files = parsed.files && typeof parsed.files === 'object' ? parsed.files : {};
      for (const [id, f] of Object.entries(files)) {
        if (!f || typeof f !== 'object') continue;
        db.files[id] = cleanFile({ ...f, id: f.id || id });
      }
      db.meta = { ...db.meta, ...(parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {}) };
      db.meta.directories = Array.isArray(db.meta.directories)
        ? [...new Set(db.meta.directories.map((p) => String(p).replace(/\\/g, '/')).filter(Boolean))].sort()
        : [];
      db.users = Array.isArray(parsed.users) ? parsed.users.map(cleanUser).filter((u) => u.id && u.name && u.passwordHash) : [];
      db.favorites = cleanFavorites(parsed.favorites);
      this.db = db;
    } catch (err) {
      if (err.code === 'ENOENT') {
        this.db = emptyDb();
      } else {
        const backup = `${this.dataFile}.corrupt-${Date.now()}`;
        try {
          await fs.rename(this.dataFile, backup);
          console.warn(`[db] Could not read gallery data; moved it to ${backup}`);
        } catch {
          console.warn('[db] Could not read gallery data; starting with an empty library.');
        }
        this.db = emptyDb();
      }
    }
    if (!/^[0-9a-f]{64}$/i.test(String(this.db.meta.authSecret || ''))) {
      this.db.meta.authSecret = newSessionSecret();
      this.scheduleSave();
    }
  }

  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch((err) => console.error('[db] Save failed:', err));
    }, 200);
  }

  async flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.saving = this.saving.then(() => this.writeNow()).catch((err) => {
      console.error('[db] Could not persist data:', err);
    });
    return this.saving;
  }

  async writeNow() {
    const tmp = `${this.dataFile}.tmp`;
    const body = JSON.stringify(this.db);
    await fs.writeFile(tmp, body, 'utf8');
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.rename(tmp, this.dataFile);
        return;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  get files() {
    return this.db.files;
  }

  get tags() {
    return this.db.tags;
  }

  getFile(id) {
    return this.db.files[id] || null;
  }

  getFileByPath(relPath) {
    return Object.values(this.db.files).find((f) => !f.missing && f.path === relPath) || null;
  }

  get users() {
    return this.db.users;
  }

  hasUsers() {
    return this.db.users.length > 0;
  }

  getUser(id) {
    return this.db.users.find((u) => u.id === id) || null;
  }

  getUserByName(name) {
    const key = fold(String(name || '').trim());
    if (!key) return null;
    return this.db.users.find((u) => fold(u.name) === key) || null;
  }

  publicUser(user) {
    if (!user) return null;
    return {
      id: user.id,
      name: user.name,
      isAdmin: Boolean(user.isAdmin),
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt || null,
    };
  }

  listMembers() {
    return [...this.db.users]
      .map((user) => this.publicUser(user))
      .sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin) || a.name.localeCompare(b.name));
  }

  createUser({ name, password, isAdmin = false }) {
    const cleanName = cleanUserName(name);
    validatePassword(password);
    if (this.getUserByName(cleanName)) {
      throw new HttpError(409, `A member named “${cleanName}” already exists.`);
    }
    const { salt, passwordHash } = hashPassword(password);
    const user = {
      id: makeId('u_'),
      name: cleanName,
      salt,
      passwordHash,
      isAdmin: Boolean(isAdmin),
      createdAt: Date.now(),
      lastLoginAt: null,
      tokenVersion: 1,
    };
    const wasFirstUser = this.db.users.length === 0;
    this.db.users.push(user);

    // Older versions had a single global favorite flag. Give those favorites to
    // the first administrator so nothing is lost when member profiles are enabled.
    if (wasFirstUser && user.isAdmin) {
      const legacy = {};
      for (const file of Object.values(this.db.files)) {
        if (file.favorite) {
          legacy[file.id] = true;
          file.favorite = false;
        }
      }
      if (Object.keys(legacy).length) {
        if (!this.db.favorites[user.id]) this.db.favorites[user.id] = {};
        Object.assign(this.db.favorites[user.id], legacy);
      }
    }
    this.scheduleSave();
    return user;
  }

  authenticate(name, password) {
    const user = this.getUserByName(name);
    if (!user) {
      verifyPassword(password, null);
      return null;
    }
    if (!verifyPassword(password, user)) return null;
    user.lastLoginAt = Date.now();
    this.scheduleSave();
    return user;
  }

  updateUser(id, patch = {}) {
    const user = this.getUser(id);
    if (!user) throw new HttpError(404, 'Member not found.');
    if (patch.name !== undefined) {
      const cleanName = cleanUserName(patch.name);
      const clash = this.getUserByName(cleanName);
      if (clash && clash.id !== id) {
        throw new HttpError(409, `A member named “${cleanName}” already exists.`);
      }
      user.name = cleanName;
    }
    if (patch.password !== undefined && patch.password !== '') {
      validatePassword(patch.password);
      const { salt, passwordHash } = hashPassword(patch.password);
      user.salt = salt;
      user.passwordHash = passwordHash;
      user.tokenVersion = (user.tokenVersion || 1) + 1;
    }
    if (patch.isAdmin !== undefined) user.isAdmin = Boolean(patch.isAdmin);
    this.scheduleSave();
    return user;
  }

  deleteUser(id) {
    const index = this.db.users.findIndex((u) => u.id === id);
    if (index === -1) throw new HttpError(404, 'Member not found.');
    const [user] = this.db.users.splice(index, 1);
    delete this.db.favorites[user.id];
    this.scheduleSave();
    return user;
  }

  favoriteMap(userId) {
    return (userId && this.db.favorites[userId]) || {};
  }

  isFavorite(userId, fileId) {
    return Boolean(userId && this.db.favorites[userId] && this.db.favorites[userId][fileId]);
  }

  setFavorite(userId, fileId, value) {
    if (!userId) return;
    if (!this.db.favorites[userId]) this.db.favorites[userId] = {};
    if (value) this.db.favorites[userId][fileId] = true;
    else delete this.db.favorites[userId][fileId];
    this.scheduleSave();
  }

  setFavoriteMany(userId, fileIds, value) {
    if (!userId) return;
    if (!this.db.favorites[userId]) this.db.favorites[userId] = {};
    for (const id of fileIds) {
      if (value) this.db.favorites[userId][id] = true;
      else delete this.db.favorites[userId][id];
    }
    this.scheduleSave();
  }

  decorateFile(file, userId) {
    if (!file) return null;
    return { ...file, favorite: this.isFavorite(userId, file.id) };
  }

  pruneFavorites() {
    const fileIds = new Set(Object.keys(this.db.files));
    for (const map of Object.values(this.db.favorites)) {
      for (const fileId of Object.keys(map)) {
        if (!fileIds.has(fileId)) delete map[fileId];
      }
    }
    this.scheduleSave();
  }

  getTag(id) {
    return this.db.tags.find((t) => t.id === id) || null;
  }

  tagBySlug(name) {
    const n = fold(normalizeTagName(name));
    return this.db.tags.find((t) => fold(t.name) === n) || null;
  }

  ensureTag(name, color) {
    const clean = normalizeTagName(name);
    if (!clean) throw new HttpError(400, 'Tag name cannot be empty.');
    const existing = this.tagBySlug(clean);
    if (existing) return { tag: existing, created: false };
    const tag = {
      id: makeId('t_'),
      name: clean,
      color: /^#[0-9a-f]{6}$/i.test(String(color || '')) ? color : colorForTag(clean),
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    this.db.tags.push(tag);
    this.scheduleSave();
    return { tag, created: true };
  }

  updateTag(id, patch) {
    const tag = this.getTag(id);
    if (!tag) throw new HttpError(404, 'Tag not found.');
    if (patch.name !== undefined) {
      const name = normalizeTagName(patch.name);
      if (!name) throw new HttpError(400, 'Tag name cannot be empty.');
      const clash = this.tagBySlug(name);
      if (clash && clash.id !== id) throw new HttpError(409, `A tag named “${clash.name}” already exists.`);
      tag.name = name;
    }
    if (patch.color !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(String(patch.color))) throw new HttpError(400, 'Invalid color.');
      tag.color = String(patch.color);
    }
    this.scheduleSave();
    return tag;
  }

  deleteTag(id) {
    const idx = this.db.tags.findIndex((t) => t.id === id);
    if (idx === -1) throw new HttpError(404, 'Tag not found.');
    const [tag] = this.db.tags.splice(idx, 1);
    for (const file of Object.values(this.db.files)) {
      if (file.tags.includes(id)) file.tags = file.tags.filter((t) => t !== id);
    }
    this.scheduleSave();
    return tag;
  }

  mergeTags(fromId, intoId) {
    if (fromId === intoId) throw new HttpError(400, 'Choose two different tags.');
    const from = this.getTag(fromId);
    const into = this.getTag(intoId);
    if (!from || !into) throw new HttpError(404, 'Tag not found.');
    for (const file of Object.values(this.db.files)) {
      if (!file.tags.includes(fromId)) continue;
      file.tags = [...new Set(file.tags.map((t) => (t === fromId ? intoId : t)))];
    }
    into.lastUsedAt = Math.max(Number(from.lastUsedAt) || 0, Number(into.lastUsedAt) || 0) || null;
    this.db.tags = this.db.tags.filter((t) => t.id !== fromId);
    this.scheduleSave();
    return into;
  }

  addDirectory(relPath) {
    const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean) return;
    const dirs = new Set(this.db.meta.directories || []);
    let acc = '';
    for (const part of clean.split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part;
      dirs.add(acc);
    }
    this.db.meta.directories = [...dirs].sort();
    this.scheduleSave();
  }

  createFile(data = {}) {
    const now = Date.now();
    const file = cleanFile({
      path: '',
      name: '',
      folder: '',
      ext: '',
      kind: 'other',
      size: 0,
      mtime: 0,
      ctime: 0,
      width: null,
      height: null,
      duration: null,
      description: '',
      rating: 0,
      favorite: false,
      tags: [],
      addedAt: now,
      missing: false,
      thumbError: null,
      hash: '',
      ...data,
      id: data.id || makeId('f_'),
    });
    this.db.files[file.id] = file;
    this.scheduleSave();
    return file;
  }

  findFileByHash(hash) {
    const wanted = String(hash || '').toLowerCase();
    if (!wanted) return null;
    return Object.values(this.db.files)
      .find((file) => !file.missing && file.hash === wanted) || null;
  }

  touchTags(tagIds) {
    const wanted = new Set(tagIds);
    if (!wanted.size) return;
    const now = Date.now();
    for (const tag of this.db.tags) {
      if (wanted.has(tag.id)) tag.lastUsedAt = now;
    }
  }

  addTagsToFiles(files, tagIds) {
    const valid = new Set(tagIds.filter((id) => this.getTag(id)));
    for (const file of files) {
      if (valid.size) file.tags = [...new Set([...file.tags, ...valid])];
    }
    this.touchTags(valid);
    this.scheduleSave();
  }

  removeTagsFromFiles(files, tagIds) {
    const remove = new Set(tagIds);
    for (const file of files) file.tags = file.tags.filter((t) => !remove.has(t));
    this.scheduleSave();
  }

  setFileTags(file, tagIds) {
    const valid = tagIds.filter((id) => this.getTag(id));
    file.tags = [...new Set(valid)];
    this.touchTags(valid);
    this.scheduleSave();
  }

  updateFile(file, patch) {
    if (patch.description !== undefined) file.description = String(patch.description).slice(0, 5000);
    if (patch.rating !== undefined) file.rating = Math.max(0, Math.min(5, Number(patch.rating) || 0));
    this.scheduleSave();
  }

  computeCounts(userId) {
    const counts = {
      all: 0,
      untagged: 0,
      favorites: 0,
      missing: 0,
      recent: 0,
      totalSize: 0,
      byKind: { image: 0, audio: 0, video: 0, pdf: 0, document: 0, other: 0 },
    };
    const favorites = this.favoriteMap(userId);
    const cutoff = Date.now() - RECENT_WINDOW;
    for (const file of Object.values(this.db.files)) {
      if (file.missing) {
        counts.missing++;
        continue;
      }
      counts.all++;
      counts.totalSize += file.size;
      if (!file.tags.length) counts.untagged++;
      if (favorites[file.id]) counts.favorites++;
      if (file.addedAt >= cutoff) counts.recent++;
      if (counts.byKind[file.kind] === undefined) counts.byKind[file.kind] = 0;
      counts.byKind[file.kind]++;
    }
    return counts;
  }

  tagCounts() {
    const map = new Map(this.db.tags.map((t) => [t.id, 0]));
    for (const file of Object.values(this.db.files)) {
      if (file.missing) continue;
      for (const id of file.tags) map.set(id, (map.get(id) || 0) + 1);
    }
    return map;
  }

  publicTags() {
    const counts = this.tagCounts();
    return this.db.tags
      .map((t) => ({ ...t, count: counts.get(t.id) || 0 }))
      .sort((a, b) => naturalCompare(a.name, b.name));
  }

  folderData() {
    const root = { path: '', name: '', count: 0, total: 0, children: new Map() };
    const ensure = (folderPath) => {
      if (!folderPath) return root;
      const parts = folderPath.split('/');
      let node = root;
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        let child = node.children.get(part);
        if (!child) {
          child = { path: acc, name: part, count: 0, total: 0, children: new Map() };
          node.children.set(part, child);
        }
        node = child;
      }
      return node;
    };
    // Empty folders are real, navigable places too.
    for (const dir of this.db.meta.directories || []) ensure(dir);
    for (const file of Object.values(this.db.files)) {
      if (file.missing) continue;
      const node = ensure(file.folder);
      node.count++;
    }
    const finalize = (node) => {
      for (const child of node.children.values()) finalize(child);
      node.total = node.count + [...node.children.values()].reduce((sum, c) => sum + c.total, 0);
      node.children = [...node.children.values()].sort((a, b) => naturalCompare(a.name, b.name));
      return node;
    };
    finalize(root);
    return { tree: root.children, rootFiles: root.count };
  }

  state(meta = {}, userId = null) {
    return {
      tags: this.publicTags(),
      counts: this.computeCounts(userId),
      folders: this.folderData(),
      meta,
    };
  }

  query(params = {}, userId = null) {
    const {
      view = 'all', q = '', tags = [], tagMode = 'any', kind = '', folder = '',
      sort = 'modified-desc', seed = '', page = 1, limit = 60, idsOnly = false,
    } = params;
    const favorites = this.favoriteMap(userId);
    const wantedTags = new Set(tags);
    const tagNameById = new Map(this.db.tags.map((t) => [t.id, t.name]));
    const tokens = fold(q).split(/\s+/).filter(Boolean);
    const cutoff = Date.now() - RECENT_WINDOW;
    const folderFilter = folder === '.' ? '' : folder;

    let files = Object.values(this.db.files).filter((file) => {
      if (view === 'missing') {
        if (!file.missing) return false;
      } else if (file.missing) {
        return false;
      }

      if (view === 'home' && file.folder !== '') return false;
      if (view === 'untagged' && file.tags.length !== 0) return false;
      if (view === 'favorites' && !favorites[file.id]) return false;
      if (view === 'recent' && file.addedAt < cutoff) return false;
      if (kind && file.kind !== kind) return false;

      if (folder !== '') {
        if (folderFilter === '') {
          if (file.folder !== '') return false;
        } else if (file.folder !== folderFilter && !file.folder.startsWith(`${folderFilter}/`)) {
          return false;
        }
      }

      if (wantedTags.size) {
        if (tagMode === 'all') {
          for (const id of wantedTags) if (!file.tags.includes(id)) return false;
        } else if (!file.tags.some((id) => wantedTags.has(id))) {
          return false;
        }
      }

      if (tokens.length) {
        const names = file.tags.map((id) => tagNameById.get(id) || '').join(' ');
        const haystack = fold(`${file.name} ${file.path} ${file.description} ${names} ${file.ext} ${file.kind}`);
        for (const token of tokens) if (!haystack.includes(token)) return false;
      }
      return true;
    });

    if (sort === 'random') {
      const s = seed || 'gallery';
      files.sort((a, b) => hash32(a.id + s) - hash32(b.id + s) || a.id.localeCompare(b.id));
    } else {
      const dir = sort.endsWith('-asc') ? 1 : -1;
      const key = sort.replace(/-(asc|desc)$/, '');
      if (key === 'name') {
        files.sort((a, b) => dir * naturalCompare(a.name, b.name) || a.id.localeCompare(b.id));
      } else if (key === 'size') {
        files.sort((a, b) => dir * (a.size - b.size) || a.id.localeCompare(b.id));
      } else if (key === 'rating') {
        files.sort((a, b) => dir * (a.rating - b.rating) || (b.mtime - a.mtime) || a.id.localeCompare(b.id));
      } else if (key === 'added') {
        files.sort((a, b) => dir * (a.addedAt - b.addedAt) || a.id.localeCompare(b.id));
      } else if (key === 'folder') {
        files.sort((a, b) => dir * naturalCompare(a.path, b.path) || a.id.localeCompare(b.id));
      } else {
        files.sort((a, b) => dir * (a.mtime - b.mtime) || a.id.localeCompare(b.id));
      }
    }

    const total = files.length;
    if (idsOnly) return { ids: files.map((f) => f.id), total };

    const perPage = Math.max(1, Math.min(200, Number(limit) || 60));
    const pages = Math.max(1, Math.ceil(total / perPage));
    const current = Math.max(1, Math.min(pages, Number(page) || 1));
    const start = (current - 1) * perPage;
    return {
      files: files.slice(start, start + perPage).map((file) => this.decorateFile(file, userId)),
      total,
      page: current,
      pages,
      limit: perPage,
    };
  }
}
