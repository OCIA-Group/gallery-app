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
  moveFiles(ids, targetFolder) {
    return request('/api/files/move', { method: 'POST', body: { ids, targetFolder } });
  },
  upload(file, folder) {
    const p = new URLSearchParams();
    if (folder) p.set('folder', folder);
    return fetch(`/api/upload?${p.toString()}`, {
      method: 'POST',
      headers: {
        'X-Filename': encodeURIComponent(file.name),
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
    }).then(async (res) => {
      if (res.status === 401) window.location.replace('/login');
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data && data.error) || `Upload failed (${res.status})`);
      return data;
    });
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
