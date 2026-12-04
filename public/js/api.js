const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function request(path, options = {}) {
  const { method = 'GET', body, signal } = options;
  const init = { method, signal, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    init.headers = { ...init.headers, ...JSON_HEADERS };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const type = res.headers.get('content-type') || '';
  let data = null;
  if (type.includes('application/json')) {
    data = await res.json().catch(() => null);
  }
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    window.location.replace('/login');
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function fileQuery(filters, { page = 1, limit = 60, idsOnly = false } = {}) {
  const p = new URLSearchParams();
  p.set('view', filters.view || 'all');
  if (filters.q) p.set('q', filters.q);
  if (filters.tags && filters.tags.length) p.set('tags', filters.tags.join(','));
  p.set('tagMode', filters.tagMode === 'all' ? 'all' : 'any');
  if (filters.kind) p.set('kind', filters.kind);
  if (filters.folder !== undefined && filters.folder !== '') p.set('folder', filters.folder);
  p.set('sort', filters.sort || 'modified-desc');
  if (filters.sort === 'random' && filters.seed) p.set('seed', filters.seed);
  p.set('page', String(page));
  p.set('limit', String(limit));
  if (idsOnly) p.set('idsOnly', '1');
  return p.toString();
}

export const api = {
  getState() {
    return request('/api/state');
  },
  getStatus() {
    return request('/api/status');
  },
  getFiles(filters, opts = {}) {
    return request(`/api/files?${fileQuery(filters, opts)}`, { signal: opts.signal });
  },
  getIds(filters) {
    return request(`/api/files?${fileQuery(filters, { idsOnly: true, limit: 200 })}`);
  },
  getFile(id) {
    return request(`/api/files/${encodeURIComponent(id)}`);
  },
  patchFile(id, patch) {
    return request(`/api/files/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
  },
  bulk(payload) {
    return request('/api/files/bulk', { method: 'POST', body: payload });
  },
  createTag(name, color) {
    return request('/api/tags', { method: 'POST', body: { name, color } });
  },
  updateTag(id, patch) {
    return request(`/api/tags/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
  },
  deleteTag(id) {
    return request(`/api/tags/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  mergeTags(from, into) {
    return request('/api/tags/merge', { method: 'POST', body: { from, into } });
  },
  rescan() {
    return request('/api/rescan', { method: 'POST' });
  },
  createFolder(parent, name) {
    return request('/api/folders', { method: 'POST', body: { parent, name } });
  },
  inspectFolder(path) {
    const p = new URLSearchParams({ path });
    return request(`/api/folders/inspect?${p.toString()}`);
  },
  deleteFolder(path, recursive = false) {
    const p = new URLSearchParams({ path, recursive: recursive ? '1' : '0' });
    return request(`/api/folders?${p.toString()}`, { method: 'DELETE' });
  },
  moveFolder(path, targetParent) {
    return request('/api/folders/move', { method: 'POST', body: { path, targetParent } });
  },
  deleteFiles(ids) {
    return request('/api/files/delete', { method: 'POST', body: { ids } });
  },
  moveFiles(ids, targetFolder) {
    return request('/api/files/move', { method: 'POST', body: { ids, targetFolder } });
  },
  async upload(file, folder, { onProgress } = {}) {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let session = null;
    let restarts = 0;
    let started = false;
    const abortSession = async () => {
      if (!session) return;
      const id = session.uploadId;
      session = null;
      try {
        await fetch(`/api/upload/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch {
        // Best effort; stale temp data is cleaned up by the server.
      }
    };
    const startSession = async () => {
      const res = await fetch('/api/upload/init', {
        method: 'POST',
        headers: { ...JSON_HEADERS, Accept: 'application/json' },
        body: JSON.stringify({ folder, name: file.name, size: file.size }),
      });
      if (res.status === 401) window.location.replace('/login');
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data && data.error) || `Could not start the upload (${res.status}).`);
      return data;
    };

    try {
      session = await startSession();
      started = true;
      let received = 0;
      let failures = 0;
      const maxChunk = session.chunkSize || 8 * 1024 * 1024;
      let chunkSize = Math.min(2 * 1024 * 1024, maxChunk);

      for (;;) {
        if (received >= file.size) {
          const res = await fetch(`/api/upload/${encodeURIComponent(session.uploadId)}/complete`, {
            method: 'POST',
            headers: { Accept: 'application/json' },
          });
          if (res.status === 401) window.location.replace('/login');
          const data = await res.json().catch(() => null);
          if (res.ok) return data;
          if (res.status === 404 && restarts < 1) {
            restarts++;
            session = await startSession();
            received = 0;
            if (onProgress) onProgress(0, file.size);
            continue;
          }
          if (res.status === 409 && data && Number.isFinite(Number(data.received))) {
            received = Number(data.received);
            continue;
          }
          throw new Error((data && data.error) || `Could not finish the upload (${res.status}).`);
        }

        const chunkSize = session.chunkSize || 8 * 1024 * 1024;
        const end = Math.min(file.size, received + chunkSize);
        const chunk = file.slice(received, end);
        let res;
        try {
          res = await fetch(`/api/upload/${encodeURIComponent(session.uploadId)}?offset=${received}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream', Accept: 'application/json' },
            body: chunk,
          });
        } catch {
          failures++;
          if (failures > 6 || chunkSize <= 256 * 1024) {
            const where = received > 0
              ? `after ${received.toLocaleString()} bytes were accepted`
              : 'before any data was accepted';
            throw new Error(`The server or proxy closed the upload connection ${where}. This is usually an upload-size limit, a firewall/WAF rule, or a dropped network connection.`);
          }
          // Some proxies reject bodies above an unknown size. Back off and
          // retry the same offset with a smaller chunk.
          chunkSize = Math.max(256 * 1024, Math.floor(chunkSize / 2));
          await wait(Math.min(4000, 400 * failures));
          continue;
        }

        if (res.status === 401) window.location.replace('/login');
        const data = await res.json().catch(() => null);

        if (res.status === 404 && restarts < 1) {
          restarts++;
          session = await startSession();
          received = 0;
          failures = 0;
          if (onProgress) onProgress(0, file.size);
          continue;
        }
        if (res.status === 409 && data && Number.isFinite(Number(data.received))) {
          received = Number(data.received);
          failures = 0;
          if (onProgress) onProgress(received, file.size);
          continue;
        }
        if (!res.ok || !data || !Number.isFinite(Number(data.received))) {
          throw new Error((data && data.error) || `Upload failed (${res.status}).`);
        }

        const next = Number(data.received);
        if (next <= received) {
          failures++;
          if (failures > 6) throw new Error('The upload stalled. Try again.');
          await wait(400 * failures);
          continue;
        }
        received = next;
        failures = 0;
        if (chunkSize < maxChunk) chunkSize = Math.min(maxChunk, chunkSize * 2);
        if (onProgress) onProgress(received, file.size);
      }
    } catch (err) {
      await abortSession();
      if (err instanceof TypeError) {
        throw new Error(started
          ? 'The connection was lost during the upload. Check your network, or the server/proxy upload limit, then try again.'
          : 'Could not reach the server to start the upload. Check that the gallery is running and that any reverse proxy or firewall allows uploads.');
      }
      throw err;
    }
  },
  getMembers() {
    return request('/api/members');
  },
  createMember(member) {
    return request('/api/members', { method: 'POST', body: member });
  },
  updateMember(id, patch) {
    return request(`/api/members/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch });
  },
  deleteMember(id) {
    return request(`/api/members/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  logout() {
    return request('/api/auth/logout', { method: 'POST' });
  },
  removeMissing() {
    return request('/api/maintenance/remove-missing', { method: 'POST' });
  },
  clearThumbs() {
    return request('/api/maintenance/clear-thumbs', { method: 'POST' });
  },
  thumbUrl(file, width = 480) {
    const q = `v=${encodeURIComponent(file.mtime)}${width === 1600 ? '&w=1600' : ''}`;
    return `/api/files/${encodeURIComponent(file.id)}/thumb?${q}`;
  },
  previewUrl(file) {
    return `/api/files/${encodeURIComponent(file.id)}/preview?v=${encodeURIComponent(file.mtime)}`;
  },
  contentUrl(file) {
    return `/api/files/${encodeURIComponent(file.id)}/content`;
  },
  downloadUrl(file) {
    return `/api/files/${encodeURIComponent(file.id)}/download`;
  },
};
