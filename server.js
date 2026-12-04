import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/db.js';
import { Scanner } from './lib/scanner.js';
import { Thumbs } from './lib/thumbs.js';
import {
  parseCookies, verifySession, sessionCookieValue, clearSessionCookie,
} from './lib/auth.js';
import {
  HttpError, jsonResponse, readJsonBody, mimeFor, parseRange, clamp, makeId,
  sanitizeFilename, toPosix, extOf, kindFor, hashFile, fileFolder,
} from './lib/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = __dirname;
const root = path.resolve(process.env.GALLERY_ROOT || path.join(__dirname, '..'));
const dataDir = path.resolve(process.env.GALLERY_DATA_DIR || path.join(__dirname, 'data'));
const thumbsDir = path.join(dataDir, 'thumbs');
const backupDir = path.join(dataDir, 'backups');
const uploadsDir = path.join(dataDir, 'uploads');
const publicDir = path.join(__dirname, 'public');
const dataFile = path.join(dataDir, 'data.json');

const UPLOAD_MAX_BYTES = 8 * 1024 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const uploads = new Map();
let finalizeLock = Promise.resolve();

if (!fs.existsSync(root)) {
  console.error(`Gallery root does not exist: ${root}`);
  process.exit(1);
}
if (root === appDir) {
  console.warn('[gallery] The library root is the app folder itself. Put media in a parent folder or set GALLERY_ROOT.');
}

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const host = process.env.HOST || '127.0.0.1';
const loopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1';
const checkHost = loopbackHost ? '127.0.0.1' : (host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host);
const setupToken = process.env.GALLERY_SETUP_TOKEN || '';
const PUBLIC_API = new Set([
  '/api/auth/state',
  '/api/auth/login',
  '/api/auth/setup',
  '/api/auth/logout',
]);
const PUBLIC_STATIC = new Set(['/login.css', '/login.js', '/favicon.svg', '/theme.js', '/robots.txt']);

const store = new Store(dataFile);
const thumbs = new Thumbs({ store, dir: thumbsDir, root });
const scanner = new Scanner({
  root,
  appDir,
  excludeDirs: [dataDir],
  store,
  onFinish: () => {
    revision++;
    thumbs.cleanup().catch((err) => console.warn('[thumbs] cleanup failed:', err.message));
  },
});

let revision = 0;
let watcher = null;
let watchTimer = null;
let server = null;

function scheduleWatchScan() {
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = setTimeout(() => {
    watchTimer = null;
    scanner.scan('watch').catch((err) => console.error('[watch] scan failed:', err.message));
  }, 1200);
}

function startWatcher() {
  try {
    const dataRel = toPosix(path.relative(root, dataDir));
    const dataTop = dataRel && !dataRel.startsWith('..') && !path.isAbsolute(dataRel)
      ? dataRel.split('/')[0]
      : null;
    watcher = fs.watch(root, { recursive: true }, (_event, filename) => {
      if (!filename) return scheduleWatchScan();
      const rel = toPosix(String(filename));
      const first = rel.split('/')[0];
      const appName = path.basename(appDir);
      if (!first) return scheduleWatchScan();
      if (first === appName) return;
      if (dataTop && first === dataTop) return;
      if (first.startsWith('.')) return;
      scheduleWatchScan();
    });
    watcher.on('error', (err) => {
      console.warn('[watch] file watcher stopped:', err.message);
      scanner.status.watching = false;
    });
    scanner.status.watching = true;
    console.log(`[watch] watching ${root}`);
  } catch (err) {
    scanner.status.watching = false;
    console.warn('[watch] recursive watching is unavailable:', err.message);
  }
}

function parseFilterParams(url) {
  const p = url.searchParams;
  return {
    view: p.get('view') || 'all',
    q: p.get('q') || '',
    tags: (p.get('tags') || '').split(',').map((s) => s.trim()).filter(Boolean),
    tagMode: p.get('tagMode') === 'all' ? 'all' : 'any',
    kind: p.get('kind') || '',
    folder: p.get('folder') ?? '',
    sort: p.get('sort') || 'modified-desc',
    seed: p.get('seed') || '',
    page: clamp(p.get('page') || 1, 1, 100000),
    limit: clamp(p.get('limit') || 60, 1, 200),
    idsOnly: p.get('idsOnly') === '1' || p.get('idsOnly') === 'true',
  };
}

function resolveTagIds(values) {
  const ids = [];
  for (const value of values || []) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const tag = store.getTag(value) || store.tagBySlug(value);
    if (tag) {
      ids.push(tag.id);
    } else {
      const { tag: created } = store.ensureTag(value);
      ids.push(created.id);
    }
  }
  return ids;
}

function resolveExistingTagIds(values) {
  const ids = [];
  for (const value of values || []) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const tag = store.getTag(value) || store.tagBySlug(value);
    if (tag) ids.push(tag.id);
  }
  return ids;
}

function contentDisposition(type, name) {
  const fallback = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies.dmg_session;
  if (!raw) return null;
  const parsed = verifySession(store.db.meta.authSecret, raw);
  if (!parsed) return null;
  const user = store.getUser(parsed.userId);
  if (!user || user.tokenVersion !== parsed.tokenVersion) return null;
  return user;
}

function setSession(req, res, user) {
  res.setHeader('Set-Cookie', sessionCookieValue(req, store.db.meta.authSecret, user));
}

function clearSession(req, res) {
  res.setHeader('Set-Cookie', clearSessionCookie(req));
}

function requestIsLoopback(req) {
  const address = String(req.socket.remoteAddress || '');
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function setupPolicy(req) {
  const needsSetup = !store.hasUsers();
  const localSetup = loopbackHost && requestIsLoopback(req);
  return {
    needsSetup,
    requiresToken: needsSetup && (Boolean(setupToken) || !localSetup),
    locked: needsSetup && !localSetup && !setupToken,
    localSetup,
  };
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function setupTokenMatches(value) {
  if (!setupToken) return false;
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(setupToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

function requireAdmin(req) {
  if (!req.user) throw new HttpError(401, 'Sign in required.');
  if (!req.user.isAdmin) throw new HttpError(403, 'Administrator access is required.');
}

function validateFolderName(raw) {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new HttpError(400, 'Folder name cannot be empty.');
  if (name.length > 120) throw new HttpError(400, 'Folder name is too long.');
  if (name === '.' || name === '..') throw new HttpError(400, 'That folder name is not allowed.');
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) throw new HttpError(400, 'Folder names cannot contain \\ / : * ? " < > |');
  if (name.startsWith('.')) throw new HttpError(400, 'Folder names cannot start with a dot.');
  if (/[. ]$/.test(name)) throw new HttpError(400, 'Folder names cannot end with a dot or space.');
  return name;
}

function folderAbsolute(rel) {
  const abs = path.resolve(root, rel || '');
  if (abs !== root && !withinRoot(abs)) throw new HttpError(403, 'Folder path is outside the gallery.');
  return abs;
}

function isInsideOrEqual(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function resolveFolderTarget(raw) {
  const rel = sanitizeFolder(raw);
  if (!rel) throw new HttpError(400, 'Choose a folder.');
  if (rel.split('/').some((part) => part.startsWith('.'))) {
    throw new HttpError(400, 'Hidden folders cannot be deleted from the gallery.');
  }
  const abs = folderAbsolute(rel);
  if (abs === root) throw new HttpError(400, 'The library root cannot be deleted.');
  if (isInsideOrEqual(abs, appDir) || isInsideOrEqual(abs, dataDir)) {
    throw new HttpError(403, 'Application and data folders cannot be deleted.');
  }
  let stat;
  try {
    stat = await fsp.lstat(abs);
  } catch {
    throw new HttpError(404, 'Folder not found.');
  }
  if (stat.isSymbolicLink()) throw new HttpError(400, 'Symbolic-link folders cannot be deleted.');
  if (!stat.isDirectory()) throw new HttpError(400, 'That path is not a folder.');
  try {
    const real = await fsp.realpath(abs);
    const realRoot = await fsp.realpath(root);
    if (real === realRoot || !isInsideOrEqual(real, realRoot)) {
      throw new HttpError(403, 'Folder resolves outside the gallery.');
    }
    if (isInsideOrEqual(real, await fsp.realpath(appDir)) || isInsideOrEqual(real, await fsp.realpath(dataDir))) {
      throw new HttpError(403, 'Application and data folders cannot be deleted.');
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, `Could not resolve folder: ${err.message}`);
  }
  return { rel, abs };
}

async function inspectFolder(abs) {
  let files = 0;
  let dirs = 0;
  let size = 0;
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      throw new HttpError(400, `Could not read the folder: ${err.message}`);
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        files++;
      } else if (entry.isDirectory()) {
        dirs++;
        await walk(full);
      } else if (entry.isFile()) {
        files++;
        try {
          size += (await fsp.stat(full)).size;
        } catch {
          // A file that disappeared mid-scan does not block inspection.
        }
      }
    }
  };
  await walk(abs);
  return { files, dirs, size, empty: files === 0 && dirs === 0 };
}

async function resolveDestinationParent(raw) {
  const rel = sanitizeFolder(raw);
  if (rel.split('/').some((part) => part.startsWith('.'))) {
    throw new HttpError(400, 'Hidden folders cannot be used as a destination.');
  }
  const abs = folderAbsolute(rel);
  let stat;
  try {
    stat = await fsp.lstat(abs);
  } catch {
    throw new HttpError(404, 'The destination folder does not exist.');
  }
  if (stat.isSymbolicLink()) throw new HttpError(400, 'Symbolic-link folders cannot be used as a destination.');
  if (!stat.isDirectory()) throw new HttpError(400, 'The destination is not a folder.');
  const real = await fsp.realpath(abs);
  const realRoot = await fsp.realpath(root);
  if (real !== realRoot && !isInsideOrEqual(real, realRoot)) {
    throw new HttpError(403, 'The destination resolves outside the gallery.');
  }
  if (isInsideOrEqual(real, await fsp.realpath(appDir)) || isInsideOrEqual(real, await fsp.realpath(dataDir))) {
    throw new HttpError(403, 'Application and data folders cannot be used as a destination.');
  }
  return { rel, abs, real };
}

function dbPathTaken(relPath, excludeId) {
  const wanted = relPath.toLowerCase();
  return Object.values(store.files).some((f) => f.id !== excludeId && f.path.toLowerCase() === wanted);
}

function uniqueDestinationName(targetFolder, targetAbs, name, excludeId) {
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  let candidate = name;
  let n = 2;
  for (;;) {
    const rel = targetFolder ? `${targetFolder}/${candidate}` : candidate;
    if (!fs.existsSync(path.join(targetAbs, candidate)) && !dbPathTaken(rel, excludeId)) return candidate;
    candidate = `${base} (${n++})${ext}`;
  }
}

function withinRoot(abs) {
  const rel = path.relative(root, abs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function fileAbsolute(file) {
  const abs = path.resolve(root, file.path);
  if (!withinRoot(abs)) throw new HttpError(403, 'File path is outside the gallery.');
  return abs;
}

async function findDuplicateByHash(hash, size, excludeId = null) {
  if (!hash) return null;
  const unhashed = [];
  for (const file of Object.values(store.files)) {
    if (file.missing || file.id === excludeId) continue;
    if (file.hash === hash) return file;
    if (!file.hash && file.size === size) unhashed.push(file);
  }
  // Files indexed before hashing was introduced may not have a hash yet.
  // Hash only same-size candidates instead of rescanning the whole library.
  for (const file of unhashed) {
    try {
      const candidate = await hashFile(fileAbsolute(file));
      if (!candidate) continue;
      file.hash = candidate;
      store.scheduleSave();
      if (candidate === hash) return file;
    } catch {
      // Missing or unreadable files cannot be duplicates.
    }
  }
  return null;
}

function duplicateUploadError(file) {
  return new HttpError(409, `This file is already in the library as “${file.path}”. Duplicate uploads are not allowed.`);
}

function uploadFor(req, id) {
  const upload = uploads.get(id);
  if (!upload || upload.userId !== req.user.id) return null;
  return upload;
}

async function drainRequest(req) {
  try {
    for await (const _chunk of req) { /* discard */ }
  } catch {
    // The client may have already gone away.
  }
}

async function abortUpload(upload) {
  if (!upload) return;
  uploads.delete(upload.id);
  await fsp.unlink(upload.tempPath).catch(() => {});
}

async function cleanupUploads({ all = false } = {}) {
  let names;
  try {
    names = await fsp.readdir(uploadsDir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    const full = path.join(uploadsDir, name);
    try {
      const stat = await fsp.stat(full);
      if (all || now - stat.mtimeMs > UPLOAD_TTL_MS) await fsp.unlink(full);
    } catch {
      // ignore individual cleanup errors
    }
  }
  if (all) uploads.clear();
}

function withFinalizeLock(task) {
  const run = finalizeLock.then(task, task);
  finalizeLock = run.then(() => {}, () => {});
  return run;
}

async function moveUploadedFile(tempPath, targetPath) {
  try {
    await fsp.rename(tempPath, targetPath);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    try {
      await fsp.copyFile(tempPath, targetPath);
    } catch (copyErr) {
      await fsp.unlink(targetPath).catch(() => {});
      throw copyErr;
    }
    await fsp.unlink(tempPath).catch(() => {});
  }
}

async function serveAbs(req, res, abs, opts = {}) {
  let stat;
  try {
    stat = await fsp.stat(abs);
  } catch {
    throw new HttpError(404, 'File not found.');
  }
  if (!stat.isFile()) throw new HttpError(404, 'File not found.');

  const type = opts.contentType || mimeFor(extOf(abs));
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': opts.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Last-Modified': new Date(stat.mtimeMs).toUTCString(),
    'Content-Disposition': contentDisposition(opts.download ? 'attachment' : 'inline', opts.name || path.basename(abs)),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (/^(image\/svg|text\/html|application\/xml)/i.test(type)) {
    headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
  }
  if (opts.etag) headers.ETag = opts.etag;
  if (opts.etag && req.headers['if-none-match'] === opts.etag) {
    res.writeHead(304, { ETag: opts.etag, 'Cache-Control': headers['Cache-Control'] });
    res.end();
    return;
  }

  const range = parseRange(req.headers.range, stat.size);
  if (range && range.invalid) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    res.end();
    return;
  }
  if (range) {
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
      'Content-Length': range.end - range.start + 1,
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(abs, { start: range.start, end: range.end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(abs);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function handleApi(req, res, url, pathname) {
  const method = req.method;

  if (pathname === '/api/auth/state' && method === 'GET') {
    const policy = setupPolicy(req);
    return jsonResponse(res, 200, {
      needsSetup: policy.needsSetup,
      setupRequiresToken: policy.requiresToken,
      setupLocked: policy.locked,
      user: store.publicUser(req.user),
    });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody(req);
    const user = store.authenticate(String(body.name || ''), String(body.password || ''));
    if (!user) {
      return jsonResponse(res, 401, { error: 'Invalid name or password.' });
    }
    setSession(req, res, user);
    await store.flush();
    return jsonResponse(res, 200, { user: store.publicUser(user) });
  }

  if (pathname === '/api/auth/setup' && method === 'POST') {
    if (store.hasUsers()) throw new HttpError(403, 'Setup has already been completed.');
    const policy = setupPolicy(req);
    if (policy.locked) {
      throw new HttpError(403, 'Setup is locked. Set GALLERY_SETUP_TOKEN on the server, then try again.');
    }
    const body = await readJsonBody(req);
    if (setupToken && !setupTokenMatches(body.setupToken)) {
      throw new HttpError(403, 'Invalid setup token.');
    }
    const user = store.createUser({
      name: body.name,
      password: body.password,
      isAdmin: true,
    });
    setSession(req, res, user);
    await store.flush();
    return jsonResponse(res, 201, { user: store.publicUser(user) });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    clearSession(req, res);
    return jsonResponse(res, 200, { ok: true });
  }

  if (!req.user) throw new HttpError(401, 'Sign in required.');

  if (pathname === '/api/state' && method === 'GET') {
    return jsonResponse(res, 200, {
      ...store.state({
        version: pkg.version,
        scan: scanner.status,
        watching: scanner.status.watching,
        revision,
      }, req.user.id),
      me: store.publicUser(req.user),
    });
  }

  if (pathname === '/api/members' && method === 'GET') {
    requireAdmin(req);
    return jsonResponse(res, 200, { members: store.listMembers() });
  }

  if (pathname === '/api/members' && method === 'POST') {
    requireAdmin(req);
    const body = await readJsonBody(req);
    const user = store.createUser({
      name: body.name,
      password: body.password,
      isAdmin: Boolean(body.isAdmin),
    });
    await store.flush();
    return jsonResponse(res, 201, { member: store.publicUser(user) });
  }

  const memberMatch = /^\/api\/members\/([^/]+)$/.exec(pathname);
  if (memberMatch && (method === 'PATCH' || method === 'DELETE')) {
    requireAdmin(req);
    const id = decodeURIComponent(memberMatch[1]);
    const target = store.getUser(id);
    if (!target) throw new HttpError(404, 'Member not found.');
    const adminCount = store.users.filter((u) => u.isAdmin).length;

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      if (body.isAdmin === false && target.isAdmin && adminCount <= 1) {
        throw new HttpError(400, 'At least one administrator is required.');
      }
      const passwordChanged = typeof body.password === 'string' && body.password !== '';
      const updated = store.updateUser(id, {
        name: body.name,
        password: body.password,
        isAdmin: body.isAdmin,
      });
      if (target.id === req.user.id && passwordChanged) {
        setSession(req, res, updated);
      }
      await store.flush();
      return jsonResponse(res, 200, {
        member: store.publicUser(updated),
        renewedSession: target.id === req.user.id && passwordChanged,
      });
    }

    if (target.id === req.user.id) throw new HttpError(400, 'You cannot delete your own profile.');
    if (target.isAdmin && adminCount <= 1) {
      throw new HttpError(400, 'At least one administrator is required.');
    }
    store.deleteUser(id);
    await store.flush();
    return jsonResponse(res, 200, { deleted: id });
  }

  if (pathname === '/api/status' && method === 'GET') {
    return jsonResponse(res, 200, {
      scan: scanner.status,
      watching: scanner.status.watching,
      revision,
    });
  }

  if (pathname === '/api/files' && method === 'GET') {
    const filters = parseFilterParams(url);
    const result = store.query(filters, req.user.id);
    return jsonResponse(res, 200, result);
  }

  if (pathname === '/api/rescan' && method === 'POST') {
    if (!scanner.running) {
      scanner.scan('manual').catch((err) => console.error('[scan] manual scan failed:', err.message));
    }
    return jsonResponse(res, 202, { started: true, scan: scanner.status });
  }

  if (pathname === '/api/scan-status' && method === 'GET') {
    return jsonResponse(res, 200, { scan: scanner.status, revision });
  }

  if (pathname === '/api/tags' && method === 'GET') {
    return jsonResponse(res, 200, { tags: store.publicTags() });
  }

  if (pathname === '/api/tags' && method === 'POST') {
    const body = await readJsonBody(req);
    const name = String(body.name ?? '');
    const { tag, created } = store.ensureTag(name, body.color);
    return jsonResponse(res, created ? 201 : 200, { tag: { ...tag, count: 0 } });
  }

  let m = /^\/api\/tags\/([^/]+)$/.exec(pathname);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const tag = store.updateTag(id, body);
      return jsonResponse(res, 200, { tag });
    }
    if (method === 'DELETE') {
      const tag = store.deleteTag(id);
      return jsonResponse(res, 200, { deleted: tag.id });
    }
  }

  if (pathname === '/api/tags/merge' && method === 'POST') {
    const body = await readJsonBody(req);
    const into = store.mergeTags(String(body.from || ''), String(body.into || ''));
    return jsonResponse(res, 200, { tag: into });
  }

  if (pathname === '/api/folders' && method === 'POST') {
    const body = await readJsonBody(req);
    const parent = sanitizeFolder(body.parent || '');
    const name = validateFolderName(body.name);
    const parentAbs = folderAbsolute(parent);
    let parentStat;
    try {
      parentStat = await fsp.stat(parentAbs);
    } catch {
      throw new HttpError(404, 'The parent folder does not exist.');
    }
    if (!parentStat.isDirectory()) throw new HttpError(400, 'The parent path is not a folder.');
    const abs = path.join(parentAbs, name);
    if (fs.existsSync(abs)) throw new HttpError(409, `A folder named “${name}” already exists here.`);
    try {
      await fsp.mkdir(abs);
    } catch (err) {
      if (err.code === 'EEXIST') throw new HttpError(409, `A folder named “${name}” already exists here.`);
      throw new HttpError(400, `Could not create the folder: ${err.message}`);
    }
    const folderRel = parent ? `${parent}/${name}` : name;
    store.addDirectory(folderRel);
    revision++;
    await store.flush();
    return jsonResponse(res, 201, { folder: folderRel, name });
  }

  if (pathname === '/api/folders/inspect' && method === 'GET') {
    requireAdmin(req);
    const folder = await resolveFolderTarget(url.searchParams.get('path') || '');
    const stats = await inspectFolder(folder.abs);
    return jsonResponse(res, 200, {
      path: folder.rel,
      name: folder.rel.split('/').pop(),
      ...stats,
    });
  }

  if (pathname === '/api/folders' && method === 'DELETE') {
    requireAdmin(req);
    const folder = await resolveFolderTarget(url.searchParams.get('path') || '');
    const recursive = ['1', 'true'].includes(String(url.searchParams.get('recursive') || '').toLowerCase());
    const stats = await inspectFolder(folder.abs);
    if (!stats.empty && !recursive) {
      throw new HttpError(409, 'This folder is not empty. Confirm deleting its contents to continue.');
    }

    try {
      if (stats.empty) await fsp.rmdir(folder.abs);
      else await fsp.rm(folder.abs, { recursive: true, force: false });
    } catch (err) {
      throw new HttpError(400, `Could not delete the folder: ${err.message}`);
    }

    const prefix = `${folder.rel}/`;
    const removedIds = [];
    for (const [id, file] of Object.entries(store.files)) {
      if (file.path === folder.rel || file.path.startsWith(prefix)) {
        delete store.files[id];
        removedIds.push(id);
      }
    }
    for (const favorites of Object.values(store.db.favorites || {})) {
      for (const id of removedIds) delete favorites[id];
    }
    store.db.meta.directories = (store.db.meta.directories || [])
      .filter((dir) => dir !== folder.rel && !dir.startsWith(prefix));
    store.scheduleSave();
    revision++;
    await store.flush();
    thumbs.cleanup().catch((err) => console.warn('[thumbs] cleanup failed:', err.message));
    console.log(`[folders] ${req.user.name} deleted "${folder.rel}" (${stats.files} files, ${stats.dirs} subfolders)`);

    return jsonResponse(res, 200, {
      deleted: folder.rel,
      files: stats.files,
      dirs: stats.dirs,
      size: stats.size,
      removedRecords: removedIds.length,
    });
  }

  if (pathname === '/api/folders/move' && method === 'POST') {
    requireAdmin(req);
    const body = await readJsonBody(req);
    const source = await resolveFolderTarget(body.path || '');
    const target = await resolveDestinationParent(body.targetParent || '');
    const sourceName = source.rel.split('/').pop();
    const currentParent = source.rel.includes('/')
      ? source.rel.slice(0, source.rel.lastIndexOf('/'))
      : '';
    if (target.rel === currentParent) {
      throw new HttpError(400, 'That folder is already in this location.');
    }

    const sourceReal = await fsp.realpath(source.abs);
    if (isInsideOrEqual(await fsp.realpath(appDir), sourceReal)
      || isInsideOrEqual(await fsp.realpath(dataDir), sourceReal)) {
      throw new HttpError(403, 'Folders containing the application or data cannot be moved.');
    }
    if (isInsideOrEqual(target.real, sourceReal)) {
      throw new HttpError(400, 'A folder cannot be moved into itself or one of its descendants.');
    }

    const destRel = target.rel ? `${target.rel}/${sourceName}` : sourceName;
    const destAbs = path.join(target.abs, sourceName);
    if (fs.existsSync(destAbs)) {
      throw new HttpError(409, `A folder named “${sourceName}” already exists in the destination.`);
    }

    try {
      await fsp.rename(source.abs, destAbs);
    } catch (err) {
      if (err.code === 'EXDEV') {
        throw new HttpError(400, 'That folder cannot be moved across filesystems. Move it on disk and rescan instead.');
      }
      throw new HttpError(400, `Could not move the folder: ${err.message}`);
    }

    const oldPrefix = source.rel;
    const oldSlash = `${oldPrefix}/`;
    let movedFiles = 0;
    const dirs = store.db.meta.directories || [];
    const remaining = [];
    const movedDirs = [];
    for (const dir of dirs) {
      if (dir === oldPrefix) {
        movedDirs.push(destRel);
      } else if (dir.startsWith(oldSlash)) {
        movedDirs.push(destRel + dir.slice(oldPrefix.length));
      } else {
        remaining.push(dir);
      }
    }
    if (!movedDirs.includes(destRel)) movedDirs.push(destRel);

    for (const file of Object.values(store.files)) {
      if (!file.path.startsWith(oldSlash)) continue;
      file.path = destRel + file.path.slice(oldPrefix.length);
      file.folder = fileFolder(file.path);
      movedFiles++;
    }

    store.db.meta.directories = [...new Set([...remaining, ...movedDirs])].sort();
    store.addDirectory(target.rel);
    store.scheduleSave();
    revision++;
    await store.flush();
    console.log(`[folders] ${req.user.name} moved "${source.rel}" to "${destRel}" (${movedFiles} files)`);

    return jsonResponse(res, 200, {
      moved: true,
      from: source.rel,
      folder: destRel,
      name: sourceName,
      files: movedFiles,
      dirs: movedDirs.length,
    });
  }

  if (pathname === '/api/files/move' && method === 'POST') {
    const body = await readJsonBody(req, 12 * 1024 * 1024);
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))].filter(Boolean);
    if (!ids.length) throw new HttpError(400, 'Choose at least one file to move.');
    const targetFolder = sanitizeFolder(body.targetFolder || '');
    const targetAbs = folderAbsolute(targetFolder);
    let targetStat;
    try {
      targetStat = await fsp.stat(targetAbs);
    } catch {
      throw new HttpError(404, 'The destination folder does not exist.');
    }
    if (!targetStat.isDirectory()) throw new HttpError(400, 'The destination is not a folder.');
    store.addDirectory(targetFolder);

    const moved = [];
    const errors = [];
    let renamedCount = 0;
    for (const id of ids) {
      const file = store.getFile(id);
      if (!file) {
        errors.push({ id, error: 'File not found in the library.' });
        continue;
      }
      if (file.missing) {
        errors.push({ id, error: `${file.name} is currently missing.` });
        continue;
      }
      if (file.folder === targetFolder) continue;
      let oldAbs;
      try {
        oldAbs = fileAbsolute(file);
        const st = await fsp.stat(oldAbs);
        if (!st.isFile()) throw new Error('Not a file.');
      } catch (err) {
        errors.push({ id, error: `${file.name} could not be found on disk.` });
        continue;
      }
      const oldName = file.name;
      const newName = uniqueDestinationName(targetFolder, targetAbs, oldName, file.id);
      const newAbs = path.join(targetAbs, newName);
      try {
        await fsp.rename(oldAbs, newAbs);
      } catch (err) {
        errors.push({ id, error: `Could not move ${oldName}: ${err.message}` });
        continue;
      }
      let st = null;
      try {
        st = await fsp.stat(newAbs);
      } catch {
        // The rename succeeded; stat is a best-effort metadata refresh.
      }
      if (newName !== oldName) renamedCount++;
      file.path = toPosix(path.relative(root, newAbs));
      file.name = newName;
      file.folder = targetFolder;
      file.ext = extOf(newName);
      file.kind = kindFor(file.ext);
      file.missing = false;
      if (st) {
        file.size = st.size;
        file.mtime = Math.floor(st.mtimeMs);
        file.ctime = Math.floor(st.birthtimeMs || st.ctimeMs);
      }
      moved.push({ id, path: file.path, name: newName, renamed: newName !== oldName });
    }
    store.scheduleSave();
    revision++;
    await store.flush();
    return jsonResponse(res, 200, {
      moved,
      errors,
      targetFolder,
      movedCount: moved.length,
      renamedCount,
    });
  }

  m = /^\/api\/files\/([^/]+)$/.exec(pathname);
  if (m && m[1] !== 'bulk' && m[1] !== 'move' && m[1] !== 'delete') {
    const id = decodeURIComponent(m[1]);
    const file = store.getFile(id);
    if (!file) throw new HttpError(404, 'File not found.');
    if (method === 'GET') return jsonResponse(res, 200, { file: store.decorateFile(file, req.user.id) });
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      if (body.description !== undefined || body.rating !== undefined) {
        store.updateFile(file, body);
      }
      if (body.favorite !== undefined) {
        store.setFavorite(req.user.id, file.id, Boolean(body.favorite));
      }
      if (Array.isArray(body.tags)) store.setFileTags(file, resolveTagIds(body.tags));
      if (Array.isArray(body.addTags)) store.addTagsToFiles([file], resolveTagIds(body.addTags));
      if (Array.isArray(body.removeTags)) store.removeTagsFromFiles([file], resolveExistingTagIds(body.removeTags));
      return jsonResponse(res, 200, {
        file: store.decorateFile(file, req.user.id),
        tags: store.publicTags(),
      });
    }
  }

  m = /^\/api\/files\/([^/]+)\/(content|download|thumb|preview)$/.exec(pathname);
  if (m && method === 'GET') {
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    const file = store.getFile(id);
    if (!file) throw new HttpError(404, 'File not found.');
    if (file.missing) throw new HttpError(410, 'This file is currently missing.');
    const abs = fileAbsolute(file);
    if (action === 'content' || action === 'download') {
      return serveAbs(req, res, abs, {
        name: file.name,
        download: action === 'download' || url.searchParams.get('download') === '1',
        contentType: mimeFor(file.ext),
      });
    }
    if (!thumbs.available) {
      return serveAbs(req, res, abs, { contentType: mimeFor(file.ext), name: file.name });
    }
    const width = action === 'preview' || url.searchParams.get('w') === '1600' ? 1600 : 480;
    const thumbPath = await thumbs.ensure(file, width);
    if (!thumbPath) throw new HttpError(404, 'No preview is available for this file.');
    return serveAbs(req, res, thumbPath, {
      contentType: 'image/webp',
      name: `${file.id}.webp`,
      immutable: true,
      etag: `"${file.id}-${file.mtime}-${width}"`,
    });
  }

  if (pathname === '/api/files/bulk' && method === 'POST') {
    const body = await readJsonBody(req, 12 * 1024 * 1024);
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const files = ids.map((id) => store.getFile(id)).filter(Boolean);
    if (Array.isArray(body.addTags) && body.addTags.length) {
      store.addTagsToFiles(files, resolveTagIds(body.addTags));
    }
    if (Array.isArray(body.removeTags) && body.removeTags.length) {
      store.removeTagsFromFiles(files, resolveExistingTagIds(body.removeTags));
    }
    if (body.favorite !== undefined) {
      store.setFavoriteMany(req.user.id, files.map((file) => file.id), Boolean(body.favorite));
    }
    if (body.rating !== undefined) {
      for (const file of files) {
        file.rating = Math.max(0, Math.min(5, Number(body.rating) || 0));
      }
      store.scheduleSave();
    }
    return jsonResponse(res, 200, { updated: files.length, tags: store.publicTags() });
  }

  if (pathname === '/api/files/delete' && method === 'POST') {
    requireAdmin(req);
    const body = await readJsonBody(req, 4 * 1024 * 1024);
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String).filter(Boolean))];
    if (!ids.length) throw new HttpError(400, 'Choose at least one file to delete.');
    const deleted = [];
    const errors = [];

    for (const id of ids) {
      const file = store.getFile(id);
      if (!file) {
        errors.push({ id, error: 'File not found in the library.' });
        continue;
      }
      let abs;
      try {
        abs = fileAbsolute(file);
      } catch (err) {
        errors.push({ id, name: file.name, error: err.message });
        continue;
      }
      if (isInsideOrEqual(abs, appDir) || isInsideOrEqual(abs, dataDir)) {
        errors.push({ id, name: file.name, error: 'Application and data files cannot be deleted.' });
        continue;
      }

      try {
        let stat;
        try {
          stat = await fsp.lstat(abs);
        } catch (err) {
          if (err.code === 'ENOENT') {
            // The file is already gone from disk; drop its record.
            delete store.files[id];
            deleted.push({ id, name: file.name, path: file.path, missing: true });
            continue;
          }
          throw err;
        }
        if (stat.isSymbolicLink()) {
          throw new HttpError(400, 'Symbolic-link files cannot be deleted from the gallery.');
        }
        if (!stat.isFile()) throw new HttpError(400, 'The path is not a regular file.');

        const real = await fsp.realpath(abs);
        const realRoot = await fsp.realpath(root);
        if (!isInsideOrEqual(real, realRoot)) {
          throw new HttpError(403, 'File resolves outside the gallery.');
        }
        await fsp.unlink(abs);
        delete store.files[id];
        deleted.push({ id, name: file.name, path: file.path, missing: false });
      } catch (err) {
        errors.push({ id, name: file.name, error: err.message || 'Could not delete the file.' });
      }
    }

    if (deleted.length) {
      store.pruneFavorites();
      store.scheduleSave();
      revision++;
      await store.flush();
      thumbs.cleanup().catch((err) => console.warn('[thumbs] cleanup failed:', err.message));
      console.log(`[files] ${req.user.name} deleted ${deleted.length} file(s): ${deleted.map((f) => f.path).join(', ')}`);
    }

    return jsonResponse(res, deleted.length ? 200 : 400, {
      deleted: deleted.length,
      files: deleted,
      errors,
      ...(deleted.length ? {} : { error: errors[0]?.error || 'No files were deleted.' }),
    });
  }

  if (pathname === '/api/upload' && method === 'POST') {
    const rawFolder = url.searchParams.get('folder') || '';
    const folder = sanitizeFolder(rawFolder);
    const headerName = req.headers['x-filename'];
    let name;
    try {
      name = sanitizeFilename(decodeURIComponent(String(headerName || 'file')));
    } catch {
      name = sanitizeFilename(String(headerName || 'file'));
    }
    if (!name) throw new HttpError(400, 'A filename is required.');
    const maxBytes = 8 * 1024 * 1024 * 1024;
    if (Number(req.headers['content-length'] || 0) > maxBytes) {
      throw new HttpError(413, 'That file is too large to upload.');
    }
    const folderAbs = path.resolve(root, folder);
    if (folderAbs !== root && !withinRoot(folderAbs)) throw new HttpError(400, 'Invalid folder.');
    await fsp.mkdir(folderAbs, { recursive: true });

    let target = path.join(folderAbs, name);
    let counter = 2;
    while (fs.existsSync(target)) {
      const ext = extOf(name);
      const base = ext ? name.slice(0, -(ext.length + 1)) : name;
      target = path.join(folderAbs, `${base} (${counter++})${ext ? `.${ext}` : ''}`);
      if (counter > 1000) throw new HttpError(409, 'Could not find a free filename.');
    }

    let stat;
    try {
      await pipeline(req, fs.createWriteStream(target, { flags: 'wx' }));
      stat = await fsp.stat(target);
    } catch (err) {
      try { await fsp.unlink(target); } catch { /* ignore */ }
      if (err && err.code === 'EEXIST') throw new HttpError(409, 'A file with that name already exists.');
      throw err;
    }
    const rel = toPosix(path.relative(root, target));
    const fileName = path.basename(target);
    const ext = extOf(fileName);
    let hash;
    try {
      hash = await hashFile(target);
    } catch (err) {
      await fsp.unlink(target).catch(() => {});
      throw new HttpError(500, `Could not verify the uploaded file: ${err.message}`);
    }

    const result = await withFinalizeLock(async () => {
      const existingAtPath = store.getFileByPath(rel);
      const duplicate = await findDuplicateByHash(hash, stat.size, existingAtPath?.id || null);
      if (duplicate) {
        await fsp.unlink(target).catch(() => {});
        throw duplicateUploadError(duplicate);
      }
      const existing = store.getFileByPath(rel);
      let file;
      if (existing) {
        existing.hash = hash;
        existing.size = stat.size;
        existing.mtime = Math.floor(stat.mtimeMs);
        existing.ctime = Math.floor(stat.birthtimeMs || stat.ctimeMs);
        existing.missing = false;
        existing.thumbError = null;
        file = existing;
      } else {
        file = store.createFile({
          path: rel,
          name: fileName,
          folder,
          ext,
          kind: kindFor(ext),
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          ctime: Math.floor(stat.birthtimeMs || stat.ctimeMs),
          hash,
        });
      }
      return {
        ok: true,
        id: file.id,
        path: rel,
        name: fileName,
        kind: kindFor(ext),
        size: stat.size,
        hash,
      };
    });
    revision++;
    return jsonResponse(res, 201, result);
  }

  if (pathname === '/api/upload/init' && method === 'POST') {
    const body = await readJsonBody(req);
    const folder = sanitizeFolder(body.folder || '');
    folderAbsolute(folder);
    const rawName = String(body.name || '').trim();
    if (!rawName) throw new HttpError(400, 'A filename is required.');
    const name = sanitizeFilename(rawName);
    const size = Math.floor(Number(body.size));
    if (!Number.isFinite(size) || size <= 0) throw new HttpError(400, 'The file is empty or its size is unknown.');
    if (size > UPLOAD_MAX_BYTES) {
      throw new HttpError(413, 'That file is too large to upload (the limit is 8 GiB).');
    }
    const active = [...uploads.values()].filter((u) => u.userId === req.user.id).length;
    if (active >= 20) throw new HttpError(429, 'Too many uploads are already in progress. Finish or cancel one and try again.');

    const uploadId = makeId('u_');
    const tempPath = path.join(uploadsDir, `${uploadId}.part`);
    await fsp.mkdir(uploadsDir, { recursive: true });
    await fsp.writeFile(tempPath, '');
    uploads.set(uploadId, {
      id: uploadId,
      userId: req.user.id,
      folder,
      name,
      size,
      tempPath,
      received: 0,
      busy: false,
      createdAt: Date.now(),
    });
    console.log(`[upload] ${req.user.name} started "${name}" (${size.toLocaleString()} bytes) in ${folder ? `"${folder}"` : 'the gallery root'}`);
    return jsonResponse(res, 201, {
      uploadId,
      name,
      size,
      chunkSize: UPLOAD_CHUNK_BYTES,
    });
  }

  m = /^\/api\/upload\/(u_[a-f0-9]{16})\/complete$/.exec(pathname);
  if (m && method === 'POST') {
    const upload = uploadFor(req, m[1]);
    if (!upload) throw new HttpError(404, 'Upload not found or already finished.');
    if (upload.busy) throw new HttpError(409, 'An upload chunk is still being written. Try again.');
    let stat;
    try {
      stat = await fsp.stat(upload.tempPath);
    } catch {
      uploads.delete(upload.id);
      throw new HttpError(404, 'The uploaded data is no longer available. Start the upload again.');
    }
    if (stat.size !== upload.size) {
      upload.received = stat.size;
      return jsonResponse(res, 409, {
        error: 'The upload is incomplete.',
        received: stat.size,
        size: upload.size,
      });
    }

    const result = await withFinalizeLock(async () => {
      let hash;
      try {
        hash = await hashFile(upload.tempPath);
      } catch (err) {
        throw new HttpError(500, `Could not verify the uploaded file: ${err.message}`);
      }
      const folderAbs = folderAbsolute(upload.folder);
      await fsp.mkdir(folderAbs, { recursive: true });
      const finalName = uniqueDestinationName(upload.folder, folderAbs, upload.name, null);
      const target = path.join(folderAbs, finalName);
      const rel = toPosix(path.relative(root, target));
      const existingAtPath = store.getFileByPath(rel);
      const duplicate = await findDuplicateByHash(hash, upload.size, existingAtPath?.id || null);
      if (duplicate) {
        await abortUpload(upload);
        throw duplicateUploadError(duplicate);
      }

      await moveUploadedFile(upload.tempPath, target);
      const targetStat = await fsp.stat(target);
      const ext = extOf(finalName);
      const kind = kindFor(ext);
      const existing = store.getFileByPath(rel);
      let file;
      if (existing) {
        existing.hash = hash;
        existing.size = targetStat.size;
        existing.mtime = Math.floor(targetStat.mtimeMs);
        existing.ctime = Math.floor(targetStat.birthtimeMs || targetStat.ctimeMs);
        existing.missing = false;
        existing.thumbError = null;
        file = existing;
      } else {
        file = store.createFile({
          path: rel,
          name: finalName,
          folder: upload.folder,
          ext,
          kind,
          size: targetStat.size,
          mtime: Math.floor(targetStat.mtimeMs),
          ctime: Math.floor(targetStat.birthtimeMs || targetStat.ctimeMs),
          hash,
        });
      }
      uploads.delete(upload.id);
      return {
        ok: true,
        id: file.id,
        path: rel,
        name: finalName,
        kind,
        size: targetStat.size,
        hash,
      };
    });

    revision++;
    console.log(`[upload] ${req.user.name} finished "${result.path}" (${result.size.toLocaleString()} bytes)`);
    return jsonResponse(res, 201, result);
  }

  m = /^\/api\/upload\/(u_[a-f0-9]{16})$/.exec(pathname);
  if (m) {
    const upload = uploadFor(req, m[1]);
    if (!upload) {
      if (method === 'DELETE') return jsonResponse(res, 200, { aborted: false });
      throw new HttpError(404, 'Upload not found or already finished.');
    }
    if (method === 'DELETE') {
      await abortUpload(upload);
      return jsonResponse(res, 200, { aborted: true });
    }
    if (method === 'PUT') {
      if (upload.busy) throw new HttpError(409, 'Another chunk is still being written. Try again.');
      const offset = Number(url.searchParams.get('offset'));
      if (!Number.isFinite(offset) || offset < 0) throw new HttpError(400, 'Invalid upload offset.');
      if (offset < upload.received) {
        await drainRequest(req);
        return jsonResponse(res, 200, { received: upload.received });
      }
      if (offset > upload.received) {
        await drainRequest(req);
        return jsonResponse(res, 409, {
          error: 'The upload offset is ahead of the server.',
          received: upload.received,
        });
      }
      const length = Number(req.headers['content-length'] || 0);
      if (length && length > UPLOAD_CHUNK_BYTES * 2) {
        await drainRequest(req);
        throw new HttpError(413, 'That upload chunk is too large.');
      }
      if (length && upload.received + length > upload.size) {
        await drainRequest(req);
        throw new HttpError(413, 'The upload is larger than the size reported at the start.');
      }

      const before = upload.received;
      upload.busy = true;
      try {
        await pipeline(req, fs.createWriteStream(upload.tempPath, { flags: 'a' }));
        const stat = await fsp.stat(upload.tempPath);
        upload.received = stat.size;
        if (upload.received > upload.size) {
          await fsp.truncate(upload.tempPath, before).catch(() => {});
          upload.received = before;
          throw new HttpError(413, 'The upload is larger than the size reported at the start.');
        }
        return jsonResponse(res, 200, { received: upload.received });
      } catch (err) {
        await fsp.truncate(upload.tempPath, before).catch(() => {});
        throw err;
      } finally {
        upload.busy = false;
      }
    }
  }

  if (pathname === '/api/backup' && method === 'GET') {
    requireAdmin(req);
    const stamp = new Date().toISOString().slice(0, 10);
    const db = store.db;
    const safe = {
      app: 'dm-gallery',
      exportedAt: new Date().toISOString(),
      db: {
        version: db.version,
        createdAt: db.createdAt,
        tags: db.tags,
        files: db.files,
        favorites: db.favorites,
        users: (db.users || []).map((user) => ({
          id: user.id,
          name: user.name,
          isAdmin: user.isAdmin,
          createdAt: user.createdAt,
          lastLoginAt: user.lastLoginAt,
        })),
        meta: {
          lastScan: db.meta.lastScan,
          directories: db.meta.directories,
        },
      },
    };
    const body = JSON.stringify(safe, null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': contentDisposition('attachment', `dm-gallery-backup-${stamp}.json`),
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    return res.end(body);
  }

  if (pathname === '/api/maintenance/remove-missing' && method === 'POST') {
    requireAdmin(req);
    let removed = 0;
    for (const [id, file] of Object.entries(store.files)) {
      if (file.missing) {
        delete store.files[id];
        removed++;
      }
    }
    store.pruneFavorites();
    store.scheduleSave();
    revision++;
    await store.flush();
    thumbs.cleanup().catch(() => {});
    return jsonResponse(res, 200, { removed });
  }

  if (pathname === '/api/maintenance/clear-thumbs' && method === 'POST') {
    requireAdmin(req);
    const result = await thumbs.clear();
    return jsonResponse(res, 200, result);
  }

  throw new HttpError(404, 'API route not found.');
}

function sanitizeFolder(raw) {
  const parts = String(raw || '').replace(/\\/g, '/').split('/').filter(Boolean);
  const clean = [];
  for (const part of parts) {
    if (part === '.' || part === '..') throw new HttpError(400, 'Invalid folder path.');
    if (/[<>:"|?*\u0000-\u001f]/.test(part)) throw new HttpError(400, 'Invalid folder name.');
    clean.push(part.slice(0, 120));
  }
  return clean.join('/');
}

const STATIC_MIME = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json',
  png: 'image/png',
  ico: 'image/x-icon',
};

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
  if (pathname === '/login') pathname = '/login.html';
  let rel;
  try {
    rel = decodeURIComponent(pathname === '/' ? 'index.html' : pathname.slice(1));
  } catch {
    throw new HttpError(400, 'Bad path.');
  }
  if (rel.includes('\0')) throw new HttpError(400, 'Bad path.');
  let abs = path.resolve(publicDir, rel);
  if (abs !== publicDir && !abs.startsWith(publicDir + path.sep)) throw new HttpError(403, 'Forbidden.');
  let stat;
  try {
    stat = await fsp.stat(abs);
  } catch {
    throw new HttpError(404, 'Not found.');
  }
  if (stat.isDirectory()) {
    abs = path.join(abs, 'index.html');
    try {
      stat = await fsp.stat(abs);
    } catch {
      throw new HttpError(404, 'Not found.');
    }
  }
  const ext = extOf(abs);
  const type = STATIC_MIME[ext] || mimeFor(ext);
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
  if (ext === 'html') {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "frame-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; ');
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(abs);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function requestHandler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site && site !== 'same-origin' && site !== 'none') {
      return jsonResponse(res, 403, { error: 'Cross-site requests are not allowed.' });
    }
  }
  const started = Date.now();
  let pathname = '/';
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    pathname = url.pathname;
    req.user = getSessionUser(req);
    const isApi = pathname.startsWith('/api/');
    const isPublicApi = PUBLIC_API.has(pathname);
    const isPublicStatic = pathname === '/login' || PUBLIC_STATIC.has(pathname);

    if (pathname === '/login') {
      if (req.user) return redirect(res, '/');
      return await serveStatic(req, res, pathname);
    }

    if (isPublicApi) {
      return await handleApi(req, res, url, pathname);
    }

    if (isPublicStatic) {
      return await serveStatic(req, res, pathname);
    }

    if (!req.user) {
      if (isApi) {
        return jsonResponse(res, 401, { error: 'Sign in required.' });
      }
      return redirect(res, '/login');
    }

    if (isApi) {
      await handleApi(req, res, url, pathname);
    } else {
      await serveStatic(req, res, pathname);
    }
    if (Date.now() - started > 4000) {
      console.log(`[slow] ${req.method} ${pathname} took ${Date.now() - started}ms`);
    }
  } catch (err) {
    if (res.headersSent || res.writableEnded || res.destroyed) {
      res.destroy();
      return;
    }
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error(`[error] ${req.method} ${pathname}:`, err);
    jsonResponse(res, status, { error: err.message || 'Server error.' });
  }
}

async function maybeDailyBackup() {
  try {
    let stat;
    try {
      stat = await fsp.stat(dataFile);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    if (!stat.isFile()) return;
    await fsp.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = path.join(backupDir, `data-${stamp}.json`);
    try {
      await fsp.access(dest);
    } catch {
      await fsp.copyFile(dataFile, dest);
      console.log(`[backup] saved ${dest}`);
    }
    const names = (await fsp.readdir(backupDir))
      .filter((n) => /^data-\d{4}-\d{2}-\d{2}\.json$/.test(n))
      .sort();
    while (names.length > 14) {
      const old = names.shift();
      await fsp.unlink(path.join(backupDir, old)).catch(() => {});
    }
  } catch (err) {
    console.warn('[backup] daily backup failed:', err.message);
  }
}

function isGalleryServer(port) {
  return new Promise((resolve) => {
    const req = http.get({
      host: checkHost,
      port,
      path: '/api/auth/state',
      timeout: 900,
      headers: { Accept: 'application/json' },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 20_000) {
          req.destroy();
          resolve(false);
        }
      });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve(res.statusCode === 200 && typeof data.needsSetup === 'boolean');
        } catch {
          resolve(false);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function openBrowserUrl(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // The URL is printed in the console anyway.
  }
}

function listen(port, attempts = 0) {
  return new Promise((resolve, reject) => {
    server = http.createServer(requestHandler);
    server.keepAliveTimeout = 30_000;
    // Uploads can legitimately take a long time. The default 5-minute request
    // timeout aborts large uploads, which browsers report as "Failed to fetch".
    server.requestTimeout = 0;
    server.timeout = 0;
    server.once('error', async (err) => {
      if (err.code === 'EADDRINUSE') {
        const alreadyRunning = await isGalleryServer(port);
        if (alreadyRunning) {
          console.log(`[server] DM Gallery is already running at http://127.0.0.1:${port}`);
          if (process.env.OPEN_BROWSER === '1' || process.argv.includes('--open')) {
            openBrowserUrl(`http://127.0.0.1:${port}`);
          }
          process.exit(0);
        }
        if (attempts < 20) {
          console.warn(`[server] port ${port} is in use; trying ${port + 1}`);
          resolve(listen(port + 1, attempts + 1));
          return;
        }
      }
      reject(err);
    });
    server.listen(port, host, () => {
      server.removeAllListeners('error');
      server.on('error', (err) => console.error('[server] error:', err.message));
      resolve(port);
    });
  });
}

async function main() {
  await fsp.mkdir(dataDir, { recursive: true });
  await store.load();

  if (!store.hasUsers() && process.env.GALLERY_ADMIN_NAME && process.env.GALLERY_ADMIN_PASSWORD) {
    try {
      const admin = store.createUser({
        name: process.env.GALLERY_ADMIN_NAME,
        password: process.env.GALLERY_ADMIN_PASSWORD,
        isAdmin: true,
      });
      console.log(`[auth] Created initial administrator “${admin.name}”.`);
    } catch (err) {
      console.warn('[auth] Could not create the initial administrator:', err.message);
    }
  }
  await store.flush();
  await maybeDailyBackup();
  await thumbs.init();
  await fsp.mkdir(uploadsDir, { recursive: true });
  await cleanupUploads({ all: true });
  setInterval(() => { cleanupUploads().catch(() => {}); }, 60 * 60 * 1000).unref();

  const preferred = Number(process.env.PORT || 4173);
  const port = await listen(Number.isFinite(preferred) ? preferred : 4173);
  const url = `http://127.0.0.1:${port}`;
  console.log('');
  console.log('  DM Gallery');
  console.log(`  Library: ${root}`);
  if (loopbackHost) {
    console.log(`  Open:    ${url}`);
  } else {
    console.log(`  Listening: ${host}:${port}`);
    console.log(`  Open:      ${url}  (local)`);
    console.log(`  Network:   http://${os.hostname()}:${port}`);
    console.warn('  [security] For remote access, serve this over HTTPS or a VPN.');
  }
  if (store.hasUsers()) {
    const admins = store.users.filter((u) => u.isAdmin).length;
    console.log(`  Members: ${store.users.length} (${admins} admin${admins === 1 ? '' : 's'})`);
  } else {
    console.log('  Setup:   no members yet — sign in to create the first administrator');
    if (setupToken) {
      console.log('  Setup token: required (GALLERY_SETUP_TOKEN)');
    } else if (!loopbackHost) {
      console.warn('  [security] Remote setup is locked. Set GALLERY_SETUP_TOKEN or GALLERY_ADMIN_NAME/GALLERY_ADMIN_PASSWORD.');
    }
  }
  console.log('');

  startWatcher();
  scanner.scan('startup').then((status) => {
    console.log(`[scan] ${status.indexed} files indexed (${status.added} new, ${status.moved} moved, ${status.hashed} hashed) in ${status.durationMs}ms`);
  }).catch((err) => console.error('[scan] initial scan failed:', err.message));

  if (process.env.OPEN_BROWSER === '1' || process.argv.includes('--open')) {
    setTimeout(() => openBrowserUrl(url), 500);
  }
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[server] ${signal}; saving data…`);
  if (watchTimer) clearTimeout(watchTimer);
  try { watcher?.close(); } catch { /* ignore */ }
  try { await store.flush(); } catch { /* ignore */ }
  if (server) {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  } else {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => console.error('[uncaught]', err));
process.on('unhandledRejection', (err) => console.error('[unhandled]', err));

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
