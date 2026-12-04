import { api } from './api.js';
import {
  icon, esc, plural, formatBytes, formatDate, formatRelative, kindMeta,
  toast, confirmDialog, createTagEditor, debounce, sortTagsByRecent,
} from './ui.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const VIEW_META = {
  home: { title: 'Home' },
  all: { title: 'All files' },
  untagged: { title: 'Untagged' },
  favorites: { title: 'Favorites' },
  recent: { title: 'Recently added' },
  missing: { title: 'Missing files' },
};

const SORTS = new Set(['modified-desc', 'modified-asc', 'added-desc', 'name-asc', 'name-desc', 'size-desc', 'rating-desc', 'random']);
const TEXT_PREVIEW_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'yml', 'yaml', 'xml']);
const TAG_COLORS = ['#6c63d8', '#d9644a', '#2f9e78', '#c2872c', '#3983c9', '#b3539f', '#6f8f3a', '#a55b34', '#3f9aa8', '#8b5ec7', '#c94f72', '#57708f'];
const LS = { layout: 'dmg.layout', sort: 'dmg.sort', theme: 'dmg.theme', columns: 'dmg.columns' };
const DEFAULT_COLUMNS = 5;

const state = {
  tags: [],
  tagMap: new Map(),
  counts: null,
  folderTree: [],
  rootFiles: 0,
  meta: null,
  me: null,
  filters: { view: 'home', q: '', tags: [], tagMode: 'any', kind: '', folder: '' },
  sort: SORTS.has(localStorage.getItem(LS.sort)) ? localStorage.getItem(LS.sort) : 'modified-desc',
  seed: Math.random().toString(36).slice(2, 10),
  files: [],
  renderedCount: 0,
  total: 0,
  page: 1,
  pages: 1,
  loading: false,
  fileAbort: null,
  initialLoaded: false,
  fatal: null,
  selection: new Set(),
  anchorId: null,
  collapsedFolders: new Set(),
  layout: localStorage.getItem(LS.layout) === 'list' ? 'list' : 'grid',
  columns: Math.max(3, Math.min(8, Number(localStorage.getItem(LS.columns)) || DEFAULT_COLUMNS)),
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  scanStatus: null,
  watching: false,
  revision: -1,
  lightbox: null,
  triage: null,
  modal: null,
  bulkEditor: null,
  pendingRefresh: false,
  pollTimer: null,
  pollBusy: false,
  stateRefreshTimer: null,
  uploading: false,
};

const dom = {
  sidebar: $('#sidebar'),
  sidebarBody: $('#sidebarBody'),
  sidebarClose: $('#sidebarClose'),
  menuBtn: $('#menuBtn'),
  mobileScrim: $('#mobileScrim'),
  content: $('#content'),
  viewTitle: $('#viewTitle'),
  viewSubtitle: $('#viewSubtitle'),
  viewActions: $('#viewActions'),
  filterBar: $('#filterBar'),
  gallery: $('#gallery'),
  emptyState: $('#emptyState'),
  listFooter: $('#listFooter'),
  scanBanner: $('#scanBanner'),
  searchInput: $('#searchInput'),
  searchClear: $('#searchClear'),
  sortSelect: $('#sortSelect'),
  columnsWrap: $('#columnsWrap'),
  columnsSelect: $('#columnsSelect'),
  folderTiles: $('#folderTiles'),
  gridBtn: $('#gridBtn'),
  listBtn: $('#listBtn'),
  themeBtn: $('#themeBtn'),
  addBtn: $('#addBtn'),
  rescanBtn: $('#rescanBtn'),
  settingsBtn: $('#settingsBtn'),
  accountBtn: $('#accountBtn'),
  userAvatar: $('#userAvatar'),
  userName: $('#userName'),
  userRole: $('#userRole'),
  userChevron: $('#userChevron'),
  watchState: $('#watchState'),
  selectionBar: $('#selectionBar'),
  toastRoot: $('#toastRoot'),
  fileInput: $('#fileInput'),
  dropOverlay: $('#dropOverlay'),
  dropTarget: $('#dropTarget'),
};

/* ==========================================================================
   Boot & top-level state
   ========================================================================== */

function init() {
  paintStaticIcons();
  bindEvents();
  applyTheme(state.theme);
  setLayout(state.layout);
  dom.sortSelect.value = state.sort;
  dom.columnsSelect.value = String(state.columns);
  applyGalleryColumns();
  showSkeletons();
  setupListObserver();
  boot();
}

function paintStaticIcons() {
  $('.brand-mark').innerHTML = icon('aperture');
  dom.sidebarClose.innerHTML = icon('close');
  dom.menuBtn.innerHTML = icon('menu');
  $('.search-icon').innerHTML = icon('search');
  dom.searchClear.innerHTML = icon('close');
  dom.gridBtn.innerHTML = icon('grid');
  dom.listBtn.innerHTML = icon('list');
  $('.add-btn .btn-icon').innerHTML = icon('plus');
  dom.rescanBtn.innerHTML = icon('refresh');
  dom.settingsBtn.innerHTML = icon('settings');
  dom.userChevron.innerHTML = icon('chevronUp');
  $('.drop-icon').innerHTML = icon('upload');
  dom.gridBtn.classList.toggle('active', state.layout === 'grid');
  dom.listBtn.classList.toggle('active', state.layout === 'list');
  updateThemeButton();
}

async function boot() {
  state.fatal = null;
  showSkeletons();
  try {
    await refreshState();
    await loadFiles({ reset: true, limit: 60 });
    state.initialLoaded = true;
    startPolling();
  } catch (err) {
    console.error(err);
    state.fatal = err.message || 'Could not connect to the gallery server.';
    state.files = [];
    state.total = 0;
    renderGallery();
    renderEmpty();
    renderViewHead();
  }
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(pollStatus, 2600);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pollStatus();
  });
  window.addEventListener('focus', () => pollStatus());
}

async function pollStatus() {
  if (state.pollBusy || document.visibilityState === 'hidden') return;
  state.pollBusy = true;
  try {
    const status = await api.getStatus();
    const wasRunning = Boolean(state.scanStatus && state.scanStatus.running);
    const previousRevision = state.revision;
    state.watching = Boolean(status.watching);
    state.scanStatus = status.scan;
    renderScanBanner();
    renderWatchState();

    const finished = wasRunning && !status.scan.running;
    const changed = status.revision !== previousRevision;
    if (finished || (changed && !status.scan.running)) {
      await refreshState();
      if (state.lightbox || state.triage || state.modal) {
        state.pendingRefresh = true;
      } else {
        await reloadPreservingScroll();
      }
      if (finished) {
        const bits = [];
        if (status.scan.added) bits.push(`${status.scan.added} new`);
        if (status.scan.moved) bits.push(`${status.scan.moved} moved`);
        if (status.scan.missing) bits.push(`${status.scan.missing} missing`);
        const message = bits.length
          ? `Library updated: ${bits.join(', ')}`
          : `Library indexed · ${status.scan.indexed ?? 0} ${plural(status.scan.indexed ?? 0, 'file')}`;
        toast(message, { type: status.scan.missing ? 'warn' : 'success', timeout: 3000 });
      }
    }
  } catch {
    // The server may be restarting; the next poll will retry.
  } finally {
    state.pollBusy = false;
  }
}

async function refreshState() {
  const data = await api.getState();
  applyState(data);
  return data;
}

function applyState(data) {
  state.tags = Array.isArray(data.tags) ? data.tags : [];
  state.tagMap = new Map(state.tags.map((t) => [t.id, t]));
  state.counts = data.counts || state.counts;
  state.folderTree = (data.folders && data.folders.tree) || [];
  state.rootFiles = (data.folders && data.folders.rootFiles) || 0;
  state.meta = data.meta || state.meta;
  state.me = data.me || state.me;
  state.scanStatus = state.meta?.scan || state.scanStatus;
  state.watching = Boolean(state.meta?.watching);
  if (typeof state.meta?.revision === 'number') state.revision = state.meta.revision;
  const validTagIds = new Set(state.tags.map((t) => t.id));
  const kept = state.filters.tags.filter((id) => validTagIds.has(id));
  if (kept.length !== state.filters.tags.length) state.filters.tags = kept;

  renderSidebar();
  renderViewHead();
  renderFilterBar();
  renderScanBanner();
  renderWatchState();
  renderUserStrip();
  refreshActiveEditors();
}

function userInitials(name) {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || '')
    .join('')
    .toUpperCase() || '?';
}

function renderUserStrip() {
  const me = state.me;
  if (!me) {
    dom.accountBtn.hidden = true;
    return;
  }
  dom.accountBtn.hidden = false;
  dom.userAvatar.textContent = userInitials(me.name);
  dom.userName.textContent = me.name;
  dom.userRole.textContent = me.isAdmin ? 'Administrator' : 'Member';
  dom.accountBtn.title = `${me.name} — ${me.isAdmin ? 'Administrator' : 'Member'}`;
}

function scheduleStateRefresh() {
  if (state.stateRefreshTimer) clearTimeout(state.stateRefreshTimer);
  state.stateRefreshTimer = setTimeout(() => {
    state.stateRefreshTimer = null;
    refreshState().catch(() => {});
  }, 320);
}

function refreshActiveEditors() {
  if (state.lightbox?.editor) state.lightbox.editor.refresh();
  if (state.triage?.editor) state.triage.editor.refresh();
  if (state.bulkEditor) state.bulkEditor.refresh();
}

async function reloadPreservingScroll() {
  const limit = Math.min(200, Math.max(60, state.files.length));
  const scrollTop = dom.content.scrollTop;
  await loadFiles({ reset: true, limit });
  dom.content.scrollTop = scrollTop;
}

function getFilters() {
  return { ...state.filters, sort: state.sort, seed: state.seed };
}

/* ==========================================================================
   Files & gallery
   ========================================================================== */

async function loadFiles({ reset = true, limit = 60, append = false, scroll = false } = {}) {
  if (state.fileAbort) state.fileAbort.abort();
  const controller = new AbortController();
  state.fileAbort = controller;
  state.loading = true;
  const page = append ? state.page + 1 : 1;
  dom.gallery.classList.add('is-loading');
  try {
    const data = await api.getFiles(getFilters(), { page, limit, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (append) {
      const known = new Set(state.files.map((f) => f.id));
      state.files.push(...data.files.filter((f) => !known.has(f.id)));
    } else {
      state.files = data.files;
    }
    state.total = data.total;
    state.page = data.page;
    state.pages = data.pages;
    renderGallery({ append });
    renderViewHead();
    renderFilterBar();
    renderEmpty();
    renderFooter();
    if (scroll) dom.content.scrollTo({ top: 0, behavior: 'auto' });
  } catch (err) {
    if (err.name === 'AbortError') return;
    console.error(err);
    toast(err.message || 'Could not load files.', { type: 'error' });
    if (!append) {
      state.files = [];
      state.total = 0;
      renderGallery();
      renderEmpty();
      renderFooter();
      renderViewHead();
    }
  } finally {
    if (state.fileAbort === controller) {
      state.loading = false;
      state.fileAbort = null;
      dom.gallery.classList.remove('is-loading');
    }
  }
}

async function loadMore() {
  if (state.loading || state.files.length >= state.total) return;
  await loadFiles({ reset: false, append: true, limit: 60 });
}

function setupListObserver() {
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      if (!state.loading && state.files.length < state.total) loadMore();
    }
  }, { root: dom.content, rootMargin: '600px 0px' });
  observer.observe(dom.listFooter);
}

function showSkeletons() {
  dom.gallery.className = `gallery ${state.layout}`;
  dom.gallery.hidden = false;
  dom.gallery.innerHTML = Array.from({ length: 8 }, () => `
    <div class="card skeleton-card" aria-hidden="true">
      <div class="sk-media"></div>
      <div class="sk-line"></div>
      <div class="sk-line short"></div>
    </div>`).join('');
  dom.emptyState.hidden = true;
  dom.listFooter.hidden = true;
}

function renderGallery({ append = false } = {}) {
  dom.gallery.className = `gallery ${state.layout}`;
  if (!state.files.length) {
    dom.gallery.innerHTML = '';
    state.renderedCount = 0;
    return;
  }
  if (append && state.renderedCount > 0) {
    const newFiles = state.files.slice(state.renderedCount);
    if (newFiles.length) {
      dom.gallery.insertAdjacentHTML('beforeend', newFiles.map((file) => cardHTML(file)).join(''));
    }
  } else {
    dom.gallery.innerHTML = state.files.map((file) => cardHTML(file)).join('');
  }
  state.renderedCount = state.files.length;
  bindCardImages(dom.gallery);
  syncSelectionUI();
}

function cardHTML(file) {
  const tags = file.tags.map((id) => state.tagMap.get(id)).filter(Boolean);
  const selected = state.selection.has(file.id);
  const meta = kindMeta(file.kind);
  const isImage = file.kind === 'image';
  const showThumb = (isImage || file.kind === 'pdf') && !file.thumbError && !file.missing;
  const extLabel = file.ext ? file.ext.toUpperCase().slice(0, 5) : 'FILE';
  const fallbackIcon = file.missing ? 'alert' : (isImage ? 'image' : meta.icon);
  const favTitle = file.favorite ? 'Remove from favorites' : 'Add to favorites';
  const cardTitle = `${file.name}\n${file.path}`;
  return `
    <article class="card${selected ? ' selected' : ''}${file.missing ? ' missing' : ''}" data-id="${file.id}" tabindex="0" aria-label="${esc(file.name)}" title="${esc(cardTitle)}">
      <div class="card-media kind-${file.kind}${showThumb ? ' loading' : ''}${file.missing ? ' is-missing' : ''}">
        <div class="media-fallback" aria-hidden="true">
          <span class="fallback-icon">${icon(fallbackIcon)}</span>
          <span class="fallback-ext">${esc(extLabel)}</span>
        </div>
        ${showThumb ? `<img data-thumb src="${api.thumbUrl(file)}" alt="${esc(file.name)}" loading="lazy" decoding="async" draggable="false">` : ''}
        <button class="overlay-btn select-toggle${selected ? ' checked' : ''}" type="button" data-action="select" aria-label="Select file" aria-pressed="${selected}">${selected ? icon('check') : ''}</button>
        <button class="overlay-btn fav-toggle${file.favorite ? ' is-fav' : ''}" type="button" data-action="fav" aria-label="${favTitle}" title="${favTitle}">${icon('star')}</button>
      </div>
      <div class="card-body">
        <div class="card-name">${esc(file.name)}</div>
        <div class="card-meta">${metaHTML(file)}</div>
      </div>
      <div class="list-meta">
        <span class="list-folder">${esc(file.folder || '/')}</span>
        <span>${formatBytes(file.size)}</span>
        <span>${formatDate(file.mtime, { short: true })}</span>
      </div>
      <div class="list-actions">
        <button class="icon-btn${file.favorite ? ' is-fav' : ''}" type="button" data-action="fav" aria-label="${favTitle}" title="${favTitle}">${icon('star')}</button>
        <button class="icon-btn list-select${selected ? ' is-selected' : ''}" type="button" data-action="select" aria-label="Select file" aria-pressed="${selected}">${selected ? icon('check') : icon('circle')}</button>
      </div>
    </article>`;
}

function metaHTML(file) {
  const tags = file.tags.map((id) => state.tagMap.get(id)).filter(Boolean);
  const missing = file.missing ? `<span class="missing-pill">${icon('alert')}Missing</span>` : '';
  if (!tags.length) {
    return `${missing}<span class="untagged-pill">${icon('tag')}Untagged</span><span class="card-kind">${esc(file.ext || 'file')}</span>`;
  }
  const shown = tags.slice(0, 2).map((tag) => `
    <span class="mini-tag" style="--tag:${tag.color}"><span class="tag-dot"></span><span>${esc(tag.name)}</span></span>`).join('');
  return `${missing}<div class="mini-tags">${shown}${tags.length > 2 ? `<span class="more-tags">+${tags.length - 2}</span>` : ''}</div><span class="card-kind">${esc(file.ext || 'file')}</span>`;
}

function bindCardImages(root) {
  for (const img of $$('img[data-thumb]', root)) {
    if (img.dataset.bound) continue;
    img.dataset.bound = '1';
    const media = img.closest('.card-media');
    const finish = (ok) => {
      img.classList.toggle('loaded', ok);
      if (!ok) img.remove();
      if (media) {
        media.classList.remove('loading');
        media.classList.toggle('has-image', ok);
      }
    };
    img.addEventListener('load', () => finish(true));
    img.addEventListener('error', () => finish(false));
    if (img.complete) finish(img.naturalWidth > 0);
  }
}

function updateCard(file) {
  const card = dom.gallery.querySelector(`.card[data-id="${file.id}"]`);
  if (!card) return;
  card.classList.toggle('selected', state.selection.has(file.id));
  const metaEl = card.querySelector('.card-meta');
  if (metaEl) metaEl.innerHTML = metaHTML(file);
  for (const btn of $$('[data-action="fav"]', card)) {
    btn.classList.toggle('is-fav', file.favorite);
    btn.setAttribute('aria-label', file.favorite ? 'Remove from favorites' : 'Add to favorites');
    btn.title = file.favorite ? 'Remove from favorites' : 'Add to favorites';
  }
  for (const btn of $$('[data-action="select"]', card)) {
    const selected = state.selection.has(file.id);
    btn.classList.toggle('checked', selected);
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-pressed', String(selected));
    if (btn.classList.contains('select-toggle')) btn.innerHTML = selected ? icon('check') : '';
    if (btn.classList.contains('list-select')) btn.innerHTML = selected ? icon('check') : icon('circle');
  }
}

function findFile(id) {
  return state.files.find((f) => f.id === id)
    || (state.lightbox && state.lightbox.file.id === id ? state.lightbox.file : null)
    || (state.triage && state.triage.queue.find((f) => f.id === id) ? state.triage.queue.find((f) => f.id === id) : null);
}

function renderFooter() {
  if (!state.files.length || state.total === 0) {
    dom.listFooter.hidden = true;
    return;
  }
  dom.listFooter.hidden = false;
  const more = state.files.length < state.total;
  dom.listFooter.innerHTML = `
    <span class="footer-count">Showing ${state.files.length.toLocaleString()} of ${state.total.toLocaleString()} ${plural(state.total, 'file')}</span>
    ${more ? `<button class="btn btn-sm" type="button" data-footer-action="more">Load more</button>` : `<span>·</span><span>End of results</span>`}`;
}

function renderEmpty() {
  const filters = state.filters;
  const counts = state.counts || { all: 0, untagged: 0, favorites: 0, recent: 0, missing: 0 };
  const hasFilter = Boolean(filters.q || filters.tags.length || filters.kind || filters.folder !== '');

  if (!state.fatal && state.total === 0 && filters.view === 'home'
    && !hasFilter && state.folderTree.length > 0) {
    dom.emptyState.hidden = true;
    dom.gallery.hidden = false;
    return;
  }

  let html = '';
  let show = false;

  if (state.fatal) {
    show = true;
    html = `
      <div class="empty-icon">${icon('alert')}</div>
      <h2>Couldn’t reach the gallery server</h2>
      <p>${esc(state.fatal)}</p>
      <div class="empty-actions">
        <button class="btn btn-primary" data-empty-action="retry">Try again</button>
      </div>`;
  } else if (state.total === 0) {
    show = true;
    if (state.scanStatus?.running && counts.all === 0) {
      html = `
        <div class="empty-icon"><span class="spinner"></span></div>
        <h2>Indexing your library…</h2>
        <p>Looking through your folders for images, audio, PDFs and other files. This usually takes a few seconds.</p>`;
    } else if (counts.all === 0) {
      html = `
        <div class="empty-icon">${icon('aperture')}</div>
        <h2>Your gallery is empty</h2>
        <p>Drop files into any subfolder of the gallery library and they’ll show up here automatically. You can also add files or create a folder from this page.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-empty-action="add">${icon('upload')}Add files</button>
          <button class="btn" data-empty-action="new-folder">${icon('plus')}New folder</button>
          <button class="btn btn-ghost" data-empty-action="rescan">${icon('refresh')}Rescan</button>
        </div>`;
    } else if (filters.folder !== '' && !filters.q && !filters.tags.length && !filters.kind && filters.view === 'all') {
      const folderLabel = filters.folder === '.' ? 'gallery root' : filters.folder;
      html = `
        <div class="empty-icon">${icon('folderOpen')}</div>
        <h2>This folder is empty</h2>
        <p>Add files here, or select files in another folder and use <strong>Move</strong> to bring them into <code>${esc(folderLabel)}</code>.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-empty-action="add">${icon('upload')}Add files here</button>
          <button class="btn" data-empty-action="view-all">Browse all files</button>
          <button class="btn btn-ghost" data-empty-action="new-folder">${icon('plus')}New subfolder</button>
        </div>`;
    } else if (filters.view === 'untagged' && !hasFilter) {
      html = `
        <div class="empty-icon" style="color:var(--ok);background:var(--ok-soft);border-color:transparent">${icon('checkCircle')}</div>
        <h2>Everything is tagged</h2>
        <p>Every file in this view has at least one tag. Nicely done.</p>
        <div class="empty-actions"><button class="btn" data-empty-action="view-all">View all files</button></div>`;
    } else if (filters.view === 'favorites' && !hasFilter) {
      html = `
        <div class="empty-icon">${icon('star')}</div>
        <h2>No favorites yet</h2>
        <p>Star files you want to come back to. They’ll collect here.</p>
        <div class="empty-actions"><button class="btn" data-empty-action="view-all">Browse all files</button></div>`;
    } else if (filters.view === 'recent' && !hasFilter) {
      html = `
        <div class="empty-icon">${icon('sparkles')}</div>
        <h2>Nothing added recently</h2>
        <p>Files you add in the last seven days will appear here.</p>
        <div class="empty-actions"><button class="btn" data-empty-action="view-all">Browse all files</button></div>`;
    } else if (filters.view === 'missing' && !hasFilter) {
      html = `
        <div class="empty-icon">${icon('checkCircle')}</div>
        <h2>No missing files</h2>
        <p>Every file the gallery knows about is present in its folder.</p>
        <div class="empty-actions"><button class="btn" data-empty-action="view-all">Browse all files</button></div>`;
    } else if (hasFilter) {
      html = `
        <div class="empty-icon">${icon('search')}</div>
        <h2>No files match</h2>
        <p>Try a different search, remove a tag, or clear the filters.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-empty-action="clear">Clear filters</button>
          <button class="btn" data-empty-action="view-all">View all files</button>
        </div>`;
    } else {
      html = `
        <div class="empty-icon">${icon('image')}</div>
        <h2>Nothing to show</h2>
        <p>Add some files to the gallery folder and rescan.</p>
        <div class="empty-actions"><button class="btn" data-empty-action="rescan">${icon('refresh')}Rescan</button></div>`;
    }
  }

  dom.emptyState.hidden = !show;
  if (show) dom.emptyState.innerHTML = html;
  dom.gallery.hidden = show;
}

function syncSelectionUI() {
  for (const card of $$('.card[data-id]', dom.gallery)) {
    const selected = state.selection.has(card.dataset.id);
    card.classList.toggle('selected', selected);
    const select = card.querySelector('.select-toggle');
    if (select) {
      select.classList.toggle('checked', selected);
      select.innerHTML = selected ? icon('check') : '';
      select.setAttribute('aria-pressed', String(selected));
    }
    const listSelect = card.querySelector('.list-select');
    if (listSelect) {
      listSelect.classList.toggle('is-selected', selected);
      listSelect.innerHTML = selected ? icon('check') : icon('circle');
      listSelect.setAttribute('aria-pressed', String(selected));
    }
  }
}

/* ==========================================================================
   Sidebar, headers, filters
   ========================================================================== */

function renderSidebar() {
  const scrollTop = dom.sidebarBody.scrollTop;
  const counts = state.counts || { all: 0, untagged: 0, favorites: 0, recent: 0, missing: 0, byKind: {} };
  const byKind = counts.byKind || {};
  const filters = state.filters;

  const baseNoFilters = !filters.q && !filters.kind && filters.folder === '' && !filters.tags.length;
  const viewActive = (view) => filters.view === view
    && (view !== 'all' && view !== 'home' || baseNoFilters);

  const nav = (action, value, iconName, label, count, active, warn = false, extraClass = '') => `
    <button class="nav-item${active ? ' active' : ''}${warn ? ' warn' : ''}${extraClass ? ` ${extraClass}` : ''}" type="button" data-side-action="${action}" data-value="${esc(value)}">
      <span class="nav-icon">${icon(iconName)}</span>
      <span class="nav-label">${esc(label)}</span>
      ${count !== undefined && count !== null ? `<span class="nav-count${warn ? ' warn' : ''}">${count.toLocaleString()}</span>` : ''}
    </button>`;

  const library = [
    nav('view', 'home', 'home', 'Home', undefined, viewActive('home')),
    nav('view', 'all', 'grid', 'All files', counts.all, viewActive('all')),
    nav('view', 'untagged', 'tag', 'Untagged', counts.untagged, filters.view === 'untagged', true),
    nav('view', 'favorites', 'star', 'Favorites', counts.favorites, filters.view === 'favorites'),
    nav('view', 'recent', 'sparkles', 'Recently added', counts.recent, filters.view === 'recent'),
  ];
  if (counts.missing > 0) {
    library.push(nav('view', 'missing', 'alert', 'Missing', counts.missing, filters.view === 'missing', true));
  }

  const typeOrder = ['image', 'audio', 'video', 'pdf', 'document', 'other'];
  const typeRows = typeOrder
    .filter((kind) => (byKind[kind] || 0) > 0)
    .map((kind) => nav('kind', kind, kindMeta(kind).icon, kindMeta(kind).plural, byKind[kind], filters.kind === kind && filters.view === 'all'));

  const rootRow = state.rootFiles > 0 ? `
    <div class="folder-row${filters.folder === '.' ? ' active' : ''}">
      <button class="folder-toggle empty" tabindex="-1" aria-hidden="true">${icon('chevronRight')}</button>
      <button class="folder-name" type="button" data-side-action="folder" data-value=".">${icon(filters.folder === '.' ? 'folderOpen' : 'folder')}<span>Root files</span></button>
      <span class="folder-count">${state.rootFiles}</span>
    </div>` : '';
  const folderTreeHTML = state.folderTree.map((node) => folderNodeHTML(node, filters)).join('');
  const foldersSection = `
    <section class="nav-section">
      <div class="section-head">
        <span class="section-label">Folders</span>
        <button class="section-action" type="button" data-side-action="new-folder" aria-label="Create a folder" title="Create a folder">${icon('plus')}</button>
      </div>
      ${rootRow}
      ${folderTreeHTML ? `<div class="folder-tree">${folderTreeHTML}</div>` : (state.rootFiles ? '' : '<div class="sidebar-empty">No folders yet.</div>')}
    </section>`;

  const tagRows = [...state.tags]
    .sort((a, b) => (b.count || 0) - (a.count || 0) || a.name.localeCompare(b.name))
    .map((tag) => `
      <button class="tag-row${filters.tags.includes(tag.id) ? ' active' : ''}" type="button" data-side-action="tag" data-value="${tag.id}" style="--tag:${tag.color}" title="${esc(tag.name)}">
        <span class="tag-dot"></span>
        <span class="tag-row-name">${esc(tag.name)}</span>
        <span class="tag-row-count">${tag.count || 0}</span>
      </button>`).join('');

  dom.sidebarBody.innerHTML = `
    <section class="nav-section">
      <div class="section-head"><span class="section-label">Library</span></div>
      ${library.join('')}
    </section>
    ${typeRows.length ? `<section class="nav-section"><div class="section-head"><span class="section-label">Types</span></div>${typeRows.join('')}</section>` : ''}
    ${foldersSection}
    <section class="nav-section">
      <div class="section-head">
        <span class="section-label">Tags</span>
        <button class="section-action" type="button" data-side-action="manage-tags" aria-label="Manage tags" title="Manage tags">${icon('settings')}</button>
      </div>
      <div class="tag-list">
        ${tagRows || '<div class="sidebar-empty">No tags yet. Tag a file to get started.</div>'}
      </div>
    </section>`;
  dom.sidebarBody.scrollTop = scrollTop;
}

function folderNodeHTML(node, filters) {
  const collapsed = state.collapsedFolders?.has?.(node.path);
  const active = filters.folder === node.path;
  const kids = node.children || [];
  const hasKids = kids.length > 0;
  const actionsHint = state.me?.isAdmin
    ? `${node.name} — right-click or long-press for actions`
    : node.name;
  return `
    <div class="folder-row${active ? ' active' : ''}">
      <button class="folder-toggle${collapsed ? '' : ' open'}${hasKids ? '' : ' empty'}" type="button" data-side-action="toggle-folder" data-value="${esc(node.path)}" aria-label="${collapsed ? 'Expand' : 'Collapse'} folder" ${hasKids ? '' : 'tabindex="-1"'}>${icon('chevronRight')}</button>
      <button class="folder-name" type="button" data-side-action="folder" data-value="${esc(node.path)}" title="${esc(actionsHint)}">${icon(active ? 'folderOpen' : 'folder')}<span>${esc(node.name)}</span></button>
      <span class="folder-count">${node.total}</span>
    </div>
    ${hasKids && !collapsed ? `<div class="folder-children">${kids.map((kid) => folderNodeHTML(kid, filters)).join('')}</div>` : ''}`;
}

let activeFolderMenu = null;

function closeFolderMenu({ restoreFocus = false } = {}) {
  if (!activeFolderMenu) return;
  const menu = activeFolderMenu;
  activeFolderMenu = null;
  menu.el.remove();
  document.removeEventListener('pointerdown', menu.onOutside, true);
  document.removeEventListener('keydown', menu.onKey, true);
  window.removeEventListener('resize', menu.onDismiss);
  window.removeEventListener('scroll', menu.onDismiss, true);
  if (restoreFocus) {
    try { menu.anchor?.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
}

function openFolderMenu(x, y, folderPath, anchor) {
  if (!state.me?.isAdmin || !folderPath || folderPath === '.') return;
  closeFolderMenu();
  const folderName = folderPath.split('/').pop();
  const el = document.createElement('div');
  el.className = 'context-menu';
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', `Actions for ${folderName}`);
  el.innerHTML = `
    <button class="context-menu-item" type="button" role="menuitem" data-folder-menu-action="open">${icon('folderOpen')}Open folder</button>
    <div class="context-menu-sep" role="separator"></div>
    <button class="context-menu-item" type="button" role="menuitem" data-folder-menu-action="move">${icon('moveFolder')}Move folder…</button>
    <button class="context-menu-item danger" type="button" role="menuitem" data-folder-menu-action="delete">${icon('trash')}Delete folder…</button>`;
  document.body.appendChild(el);

  const rect = el.getBoundingClientRect();
  const pad = 8;
  let left = Number(x) || 0;
  let top = Number(y) || 0;
  if (!left && !top && anchor) {
    const box = anchor.getBoundingClientRect();
    left = box.left + 10;
    top = box.bottom + 4;
  }
  left = Math.max(pad, Math.min(left, window.innerWidth - rect.width - pad));
  top = Math.max(pad, Math.min(top, window.innerHeight - rect.height - pad));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;

  const items = [...el.querySelectorAll('[role="menuitem"]')];
  const focusItem = (index) => items[(index + items.length) % items.length]?.focus({ preventScroll: true });
  const onOutside = (e) => {
    if (!el.contains(e.target)) closeFolderMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFolderMenu({ restoreFocus: true });
      return;
    }
    if (e.key === 'Tab') {
      closeFolderMenu();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const current = items.indexOf(document.activeElement);
    if (e.key === 'Home') focusItem(0);
    else if (e.key === 'End') focusItem(items.length - 1);
    else if (e.key === 'ArrowDown') focusItem(current + 1);
    else focusItem(current - 1);
  };
  const onDismiss = () => closeFolderMenu();
  el.addEventListener('click', (e) => {
    const item = e.target.closest('[data-folder-menu-action]');
    if (!item) return;
    e.preventDefault();
    e.stopPropagation();
    const action = item.dataset.folderMenuAction;
    closeFolderMenu();
    if (action === 'open') selectFolder(folderPath);
    else if (action === 'move') openMoveFolderDialog(folderPath);
    else if (action === 'delete') openDeleteFolderDialog(folderPath);
  });
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onDismiss);
  window.addEventListener('scroll', onDismiss, true);
  activeFolderMenu = { el, onOutside, onKey, onDismiss, anchor };
  items[0]?.focus({ preventScroll: true });
}

function renderViewHead() {
  const filters = state.filters;
  const counts = state.counts || { all: 0, untagged: 0, favorites: 0, recent: 0, missing: 0, totalSize: 0 };
  let title = VIEW_META[filters.view]?.title || 'All files';
  let dot = null;
  const baseAll = filters.view === 'all' && !filters.q && !filters.tags.length && !filters.kind && filters.folder === '';

  if (filters.q) {
    title = 'Search';
  } else if (filters.tags.length) {
    const tags = filters.tags.map((id) => state.tagMap.get(id)).filter(Boolean);
    if (tags.length === 1) {
      title = tags[0].name;
      dot = tags[0].color;
    } else if (tags.length > 1) {
      title = `${tags[0]?.name || 'Tags'} +${tags.length - 1}`;
      dot = tags[0]?.color || null;
    }
  } else if (filters.folder !== '') {
    title = filters.folder === '.' ? 'Root files' : filters.folder.split('/').pop();
  } else if (filters.kind) {
    title = kindMeta(filters.kind).plural;
  }

  const baseHome = filters.view === 'home'
    && !filters.q && !filters.tags.length && !filters.kind && filters.folder === '';
  const parts = baseHome
    ? [
      `${state.folderTree.length.toLocaleString()} ${plural(state.folderTree.length, 'folder')}`,
      `${state.total.toLocaleString()} ${plural(state.total, 'file')} at root`,
    ]
    : [`${state.total.toLocaleString()} ${plural(state.total, 'file')}`];
  if (filters.q) parts.push(`matching “${filters.q}”`);
  if (filters.folder !== '' && title !== (filters.folder === '.' ? 'Root files' : filters.folder.split('/').pop())) {
    parts.push(`in ${filters.folder === '.' ? 'root' : filters.folder}`);
  }
  if (filters.kind && !filters.tags.length && !filters.q && !filters.folder) {
    // title already communicates the kind
  }
  if (filters.view === 'untagged' && !filters.q && !filters.tags.length && filters.folder === '' && !filters.kind && state.total > 0) {
    parts.push('waiting for tags');
  }
  if (filters.view === 'favorites' && state.total > 0 && !filters.q && !filters.tags.length) parts.push('starred');
  if (filters.view === 'missing' && state.total > 0) parts.push('currently unavailable');
  if (baseAll && counts.totalSize) parts.push(formatBytes(counts.totalSize));
  if (!baseAll && filters.q && filters.tags.length) parts.push(`${filters.tags.length} ${plural(filters.tags.length, 'tag')}`);

  dom.viewTitle.innerHTML = `${dot ? `<span class="title-dot" style="--tag:${dot}"></span>` : ''}${esc(title)}`;
  dom.viewSubtitle.innerHTML = parts.map((part) => `<span>${esc(part)}</span>`).join('<span class="sep">·</span>');
  document.title = `${title} · DM Gallery`;

  let actions = '';
  if (counts.untagged > 0 && filters.view !== 'missing') {
    actions += `<button class="btn ${filters.view === 'untagged' ? 'btn-primary' : 'btn-soft'}" type="button" data-view-action="triage">${icon('sparkles')}Triage ${counts.untagged} untagged</button>`;
  }
  if (filters.view === 'missing') {
    actions += `<button class="btn" type="button" data-view-action="settings">${icon('settings')}Missing file settings</button>`;
  }
  dom.viewActions.innerHTML = actions;
  renderFolderTiles();
}

function renderFolderTiles() {
  const filters = state.filters;
  const show = filters.view === 'home'
    && !filters.q && !filters.tags.length && !filters.kind && filters.folder === ''
    && state.folderTree.length > 0;
  if (!show) {
    dom.folderTiles.hidden = true;
    dom.folderTiles.innerHTML = '';
    return;
  }
  const folders = state.folderTree;
  dom.folderTiles.hidden = false;
  dom.folderTiles.innerHTML = `
    <div class="home-section-label">${icon('folder')}Folders <span>${folders.length}</span></div>
    <div class="folder-tile-grid">
      ${folders.map((node) => `
        <button class="folder-tile" type="button" data-folder-tile="${esc(node.path)}">
          <span class="folder-tile-icon">${icon('folder')}</span>
          <span class="folder-tile-name">${esc(node.name)}</span>
          <span class="folder-tile-meta">${node.total.toLocaleString()} ${plural(node.total, 'file')}${node.children.length ? ` · ${node.children.length} ${plural(node.children.length, 'folder')}` : ''}</span>
        </button>`).join('')}
    </div>`;
}

function renderFilterBar() {
  const filters = state.filters;
  const chips = [];
  for (const id of filters.tags) {
    const tag = state.tagMap.get(id);
    if (!tag) continue;
    chips.push(`
      <span class="filter-chip" style="--tag:${tag.color}">
        <span class="tag-dot"></span>${esc(tag.name)}
        <button class="filter-x" type="button" data-remove-tag="${tag.id}" aria-label="Remove tag filter">${icon('close')}</button>
      </span>`);
  }
  if (filters.folder !== '') {
    chips.push(`
      <span class="filter-chip">${icon('folderOpen', 'icon-sm')}${esc(filters.folder === '.' ? 'Root files' : filters.folder)}
        <button class="filter-x" type="button" data-remove-folder="1" aria-label="Remove folder filter">${icon('close')}</button>
      </span>`);
  }
  if (filters.kind) {
    chips.push(`
      <span class="filter-chip">${icon(kindMeta(filters.kind).icon, 'icon-sm')}${esc(kindMeta(filters.kind).plural)}
        <button class="filter-x" type="button" data-remove-kind="1" aria-label="Remove type filter">${icon('close')}</button>
      </span>`);
  }
  if (!chips.length) {
    dom.filterBar.hidden = true;
    dom.filterBar.innerHTML = '';
    return;
  }
  dom.filterBar.hidden = false;
  dom.filterBar.innerHTML = `
    ${chips.join('')}
    ${filters.tags.length > 1 ? `
      <div class="filter-mode" role="group" aria-label="Tag matching mode">
        <button type="button" class="${filters.tagMode === 'any' ? 'active' : ''}" data-tag-mode="any">Any tag</button>
        <button type="button" class="${filters.tagMode === 'all' ? 'active' : ''}" data-tag-mode="all">All tags</button>
      </div>` : ''}
    <button class="clear-filters" type="button" data-clear-filters="1">Clear all</button>`;
}

function renderScanBanner() {
  const scan = state.scanStatus;
  if (!scan || !scan.running) {
    dom.scanBanner.hidden = true;
    return;
  }
  dom.scanBanner.hidden = false;
  dom.scanBanner.innerHTML = `<span class="spinner"></span><span>Indexing library…</span><span class="scan-banner-note">${scan.scanned ? `${scan.scanned.toLocaleString()} files scanned` : 'Looking for files'}</span>`;
}

function renderWatchState() {
  if (!dom.watchState) return;
  if (state.scanStatus?.running) {
    dom.watchState.className = 'watch-state';
    dom.watchState.innerHTML = '<span class="spinner"></span><span>Scanning…</span>';
  } else if (state.watching) {
    dom.watchState.className = 'watch-state';
    dom.watchState.innerHTML = '<span class="dot"></span><span>Watching for changes</span>';
  } else {
    dom.watchState.className = 'watch-state offline';
    dom.watchState.innerHTML = '<span class="dot"></span><span>Manual rescan</span>';
  }
  dom.rescanBtn.disabled = Boolean(state.scanStatus?.running);
  dom.rescanBtn.title = state.scanStatus?.running ? 'Scan already in progress' : 'Rescan library now';
}

function applySearch() {
  const q = dom.searchInput.value.trim();
  dom.searchClear.hidden = !dom.searchInput.value;
  if (q === state.filters.q) return;
  // Searching from Home should search the whole library.
  if (q && state.filters.view === 'home') {
    changeFilters({ view: 'all', q }, { scroll: true });
  } else {
    changeFilters({ q }, { scroll: true, sidebar: false });
  }
}

const searchDebounced = debounce(applySearch, 240);

function syncSearchInput() {
  dom.searchInput.value = state.filters.q || '';
  dom.searchClear.hidden = !dom.searchInput.value;
}

function changeFilters(patch, { resetSelection = true, scroll = false, sidebar = true } = {}) {
  Object.assign(state.filters, patch);
  if (resetSelection) {
    state.selection.clear();
    state.anchorId = null;
    renderSelectionBar();
  }
  if (sidebar) renderSidebar();
  renderViewHead();
  renderFilterBar();
  loadFiles({ reset: true, limit: 60, scroll });
}

function resetToView(view) {
  state.filters = { view, q: '', tags: [], tagMode: state.filters.tagMode, kind: '', folder: '' };
  syncSearchInput();
  state.selection.clear();
  state.anchorId = null;
  renderSelectionBar();
  renderSidebar();
  renderViewHead();
  renderFilterBar();
  loadFiles({ reset: true, limit: 60, scroll: true });
  closeMobileSidebar();
}

function selectKind(kind) {
  changeFilters({ view: 'all', kind, tags: [], folder: '', q: '' }, { scroll: true });
  syncSearchInput();
  closeMobileSidebar();
}

function selectFolder(folder) {
  changeFilters({ view: 'all', folder, tags: [], kind: '', q: '' }, { scroll: true });
  syncSearchInput();
  closeMobileSidebar();
}

function toggleTag(tagId) {
  const has = state.filters.tags.includes(tagId);
  const tags = has ? state.filters.tags.filter((id) => id !== tagId) : [...state.filters.tags, tagId];
  changeFilters({ view: 'all', tags }, { scroll: true });
  closeMobileSidebar();
}

function clearAllFilters() {
  state.filters = { view: 'home', q: '', tags: [], tagMode: state.filters.tagMode, kind: '', folder: '' };
  syncSearchInput();
  state.selection.clear();
  state.anchorId = null;
  renderSelectionBar();
  renderSidebar();
  renderViewHead();
  renderFilterBar();
  loadFiles({ reset: true, limit: 60, scroll: true });
}

/* ==========================================================================
   Selection & file mutations
   ========================================================================== */

function renderSelectionBar() {
  const count = state.selection.size;
  if (!count) {
    dom.selectionBar.hidden = true;
    dom.selectionBar.innerHTML = '';
    return;
  }
  const allSelected = state.total > 0 && count >= state.total;
  dom.selectionBar.hidden = false;
  dom.selectionBar.innerHTML = `
    <span class="selection-count">${count.toLocaleString()} selected <span>of ${state.total.toLocaleString()}</span></span>
    <button class="btn btn-sm" type="button" data-selection-action="tag">${icon('tag')}<span class="btn-label">Tag</span></button>
    <button class="btn btn-sm" type="button" data-selection-action="move">${icon('folderOpen')}<span class="btn-label">Move</span></button>
    <button class="btn btn-sm" type="button" data-selection-action="fav">${icon('star')}<span class="btn-label">Favorite</span></button>
    <button class="btn btn-sm" type="button" data-selection-action="unfav">${icon('star')}<span class="btn-label">Unfavorite</span></button>
    ${state.me?.isAdmin ? `<button class="btn btn-sm btn-danger" type="button" data-selection-action="delete">${icon('trash')}<span class="btn-label">Delete</span></button>` : ''}
    <span class="divider"></span>
    <button class="btn btn-sm" type="button" data-selection-action="all" title="Select every file matching the current filters">${allSelected ? 'All selected' : 'Select all'}</button>
    <button class="icon-btn selection-close" type="button" data-selection-action="clear" aria-label="Clear selection" title="Clear selection">${icon('close')}</button>`;
}

function toggleSelection(id, { shift = false, value } = {}) {
  const current = state.selection.has(id);
  if (shift && state.anchorId) {
    const anchorIndex = state.files.findIndex((f) => f.id === state.anchorId);
    const index = state.files.findIndex((f) => f.id === id);
    if (anchorIndex !== -1 && index !== -1) {
      const [a, b] = anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
      for (let i = a; i <= b; i++) state.selection.add(state.files[i].id);
      state.anchorId = id;
      syncSelectionUI();
      renderSelectionBar();
      return;
    }
  }
  const next = value !== undefined ? value : !current;
  if (next) state.selection.add(id);
  else state.selection.delete(id);
  state.anchorId = id;
  syncSelectionUI();
  renderSelectionBar();
}

async function selectAllMatching() {
  if (state.total > 0 && state.selection.size >= state.total) {
    state.selection.clear();
    syncSelectionUI();
    renderSelectionBar();
    return;
  }
  try {
    const data = await api.getIds(getFilters());
    state.selection = new Set(data.ids);
    syncSelectionUI();
    renderSelectionBar();
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
}

async function setFavorite(file, value) {
  const previous = file.favorite;
  file.favorite = value;
  updateFileEverywhere(file);
  try {
    await api.patchFile(file.id, { favorite: value });
    scheduleStateRefresh();
    if (!value && state.filters.view === 'favorites') {
      if (!state.lightbox && !state.triage && !state.modal) await reloadPreservingScroll();
      else state.pendingRefresh = true;
    }
  } catch (err) {
    file.favorite = previous;
    updateFileEverywhere(file);
    toast(err.message, { type: 'error' });
  }
}

async function deleteFilesWithConfirmation(ids) {
  if (!state.me?.isAdmin) {
    toast('Only administrators can delete files.', { type: 'warn' });
    return;
  }
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return;
  const known = new Map();
  for (const file of state.files) if (unique.includes(file.id)) known.set(file.id, file);
  if (state.lightbox) known.set(state.lightbox.file.id, state.lightbox.file);
  const single = unique.length === 1 ? known.get(unique[0]) : null;
  const label = single ? `“${esc(single.name)}”` : `${unique.length.toLocaleString()} files`;
  const ok = await confirmDialog({
    title: single ? 'Delete this file permanently?' : `Delete ${unique.length.toLocaleString()} files permanently?`,
    message: `This removes ${label} from the library <strong>and deletes the original file from disk</strong>. This cannot be undone.`,
    confirmLabel: single ? 'Delete file' : 'Delete files',
    danger: true,
  });
  if (!ok) return;

  try {
    const result = await api.deleteFiles(unique);
    const deletedIds = new Set((result.files || []).map((file) => file.id));
    if (!deletedIds.size) throw new Error(result.errors?.[0]?.error || 'No files were deleted.');

    state.files = state.files.filter((file) => !deletedIds.has(file.id));
    for (const id of deletedIds) state.selection.delete(id);
    if (state.anchorId && deletedIds.has(state.anchorId)) state.anchorId = null;
    if (state.lightbox && deletedIds.has(state.lightbox.file.id)) {
      if (state.lightbox.editor) state.lightbox.editor.destroy();
      if (state.lightbox.descTimer) clearTimeout(state.lightbox.descTimer);
      const overlay = $('.lightbox');
      if (overlay) overlay.remove();
      state.lightbox = null;
      state.pendingRefresh = false;
    }

    renderSelectionBar();
    await refreshState();
    await reloadPreservingScroll();
    const failed = result.errors?.length || 0;
    if (failed) {
      toast(`Deleted ${deletedIds.size.toLocaleString()} ${plural(deletedIds.size, 'file')}. ${failed} could not be deleted: ${result.errors[0].error}`, { type: 'warn', timeout: 5200 });
    } else {
      toast(`Deleted ${deletedIds.size.toLocaleString()} ${plural(deletedIds.size, 'file')}.`, { type: 'success' });
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
}

function updateFileEverywhere(file) {
  updateCard(file);
  if (state.lightbox?.file.id === file.id) {
    const overlay = $('.lightbox');
    if (overlay) {
      for (const btn of $$('[data-lb-action="fav"]', overlay)) {
        btn.classList.toggle('is-fav', file.favorite);
        btn.classList.toggle('on', file.favorite);
        btn.setAttribute('aria-label', file.favorite ? 'Remove from favorites' : 'Add to favorites');
      }
      const label = overlay.querySelector('[data-fav-label]');
      if (label) label.textContent = file.favorite ? 'Favorited' : 'Favorite';
    }
  }
}

async function createTagWithFeedback(name) {
  try {
    return await ensureTag(name);
  } catch (err) {
    toast(err.message || 'Could not create that tag.', { type: 'error' });
    throw err;
  }
}

async function ensureTag(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!clean) throw new Error('Tag name cannot be empty.');
  const existing = state.tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  const { tag } = await api.createTag(clean);
  let found = state.tags.find((t) => t.id === tag.id);
  if (!found) {
    found = { ...tag, count: 0 };
    state.tags.push(found);
    state.tags.sort((a, b) => a.name.localeCompare(b.name));
  }
  state.tagMap.set(found.id, found);
  scheduleStateRefresh();
  return found;
}

function mountFileTagEditor(container, file, { onAfterChange } = {}) {
  const editor = createTagEditor({
    getTags: () => state.tags,
    selectedIds: file.tags,
    placeholder: 'Add a tag…',
    allowCreate: true,
    onCreate: createTagWithFeedback,
    onAdd: async (tag) => {
      try {
        await api.patchFile(file.id, { addTags: [tag.id] });
        if (!file.tags.includes(tag.id)) file.tags.push(tag.id);
        updateCard(file);
        updateLightboxTagCount(file);
        if (onAfterChange) onAfterChange(file);
        scheduleStateRefresh();
        state.pendingRefresh = true;
      } catch (err) {
        editor.setSelected(file.tags);
        toast(err.message, { type: 'error' });
      }
    },
    onRemove: async (tag) => {
      try {
        await api.patchFile(file.id, { removeTags: [tag.id] });
        file.tags = file.tags.filter((id) => id !== tag.id);
        updateCard(file);
        updateLightboxTagCount(file);
        if (onAfterChange) onAfterChange(file);
        scheduleStateRefresh();
        state.pendingRefresh = true;
      } catch (err) {
        editor.setSelected(file.tags);
        toast(err.message, { type: 'error' });
      }
    },
  });
  container.appendChild(editor.el);
  return editor;
}

function updateLightboxTagCount(file) {
  if (state.lightbox?.file.id !== file.id) return;
  const count = $('#lbTagCount');
  if (count) count.textContent = String(file.tags.length);
}

/* ==========================================================================
   Lightbox
   ========================================================================== */

function openLightbox(id) {
  const index = state.files.findIndex((f) => f.id === id);
  if (index === -1) return;
  closeMobileSidebar();
  state.lightbox = { index, file: state.files[index], descValue: state.files[index].description, descDirty: false };
  renderLightbox();
}

function renderLightbox() {
  if (!state.lightbox) return;
  const old = $('.lightbox');
  if (old) old.remove();
  if (state.lightbox.editor) state.lightbox.editor.destroy();
  const { file, index } = state.lightbox;
  const overlay = document.createElement('div');
  overlay.className = 'lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', file.name);
  overlay.innerHTML = lightboxHTML(file, index);
  document.body.appendChild(overlay);

  const image = $('#lbImage', overlay);
  if (image) {
    setupZoom(image);
    image.addEventListener('load', () => {
      if (image.naturalWidth && (!file.width || !file.height)) {
        file.width = image.naturalWidth;
        file.height = image.naturalHeight;
        const dims = $('#lbDims', overlay);
        if (dims) dims.textContent = `${file.width} × ${file.height}`;
      }
    });
    image.addEventListener('error', () => {
      const stage = $('.lb-media', overlay);
      if (stage) stage.innerHTML = genericStageHTML(file, 'This preview could not be loaded. You can still open the original file.');
      const hint = $('.lb-hint', overlay);
      if (hint) hint.remove();
    });
  }
  const text = $('#lbText', overlay);
  if (text) loadTextPreview(file, text);

  const tagTarget = $('#lbTagEditor', overlay);
  if (tagTarget) {
    state.lightbox.editor = mountFileTagEditor(tagTarget, file);
  }

  const desc = $('#lbDescription', overlay);
  if (desc) {
    desc.value = state.lightbox.descValue ?? file.description ?? '';
    desc.addEventListener('input', () => {
      state.lightbox.descValue = desc.value;
      state.lightbox.descDirty = true;
      setLbSaveState('Unsaved');
      if (state.lightbox.descTimer) clearTimeout(state.lightbox.descTimer);
      state.lightbox.descTimer = setTimeout(() => flushLbDescription(), 700);
    });
  }

  overlay.addEventListener('click', (e) => {
    const action = e.target.closest('[data-lb-action]');
    const rating = e.target.closest('[data-lb-rating]');
    if (rating) {
      e.preventDefault();
      setRating(file, Number(rating.dataset.lbRating));
      return;
    }
    if (!action) return;
    e.preventDefault();
    const name = action.dataset.lbAction;
    if (name === 'close') closeLightbox();
    else if (name === 'prev') lightboxGo(-1);
    else if (name === 'next') lightboxGo(1);
    else if (name === 'fav') setFavorite(file, !file.favorite);
    else if (name === 'move') openMoveDialog([file.id], { fromLightbox: true });
    else if (name === 'delete') deleteFilesWithConfirmation([file.id]);
    else if (name === 'zoom-reset') {
      const img = $('#lbImage', overlay);
      if (img) {
        img.style.transform = '';
        img.classList.remove('zoomed');
      }
    }
  });

  preloadNeighbours();
  setTimeout(() => $('.lb-close', overlay)?.focus(), 20);
}

function lightboxHTML(file, index) {
  const meta = kindMeta(file.kind);
  const hasPrev = index > 0;
  const hasNext = index < state.files.length - 1 || state.files.length < state.total;
  const isImage = file.kind === 'image';
  const total = state.total || state.files.length;
  return `
    <div class="lb-header">
      <div class="lb-fileinfo">
        <div class="lb-name">${esc(file.name)}</div>
        <div class="lb-path">${esc(file.path)}</div>
      </div>
      <div class="lb-actions">
        <button class="icon-btn${file.favorite ? ' is-fav' : ''}" type="button" data-lb-action="fav" aria-label="${file.favorite ? 'Remove from favorites' : 'Add to favorites'}" title="${file.favorite ? 'Remove from favorites' : 'Add to favorites'}">${icon('star')}</button>
        <a class="icon-btn" href="${api.contentUrl(file)}" target="_blank" rel="noopener" aria-label="Open original" title="Open original">${icon('external')}</a>
        <a class="icon-btn" href="${api.downloadUrl(file)}" download aria-label="Download" title="Download">${icon('download')}</a>
        <button class="icon-btn lb-close" type="button" data-lb-action="close" aria-label="Close" title="Close (Esc)">${icon('close')}</button>
      </div>
    </div>
    <div class="lb-body">
      <div class="lb-stage">
        <button class="lb-nav prev" type="button" data-lb-action="prev" aria-label="Previous file" ${hasPrev ? '' : 'disabled'}>${icon('arrowLeft')}</button>
        <div class="lb-media">${stageHTML(file)}</div>
        ${isImage ? '<div class="lb-hint">Scroll to zoom · drag to pan · double-click to reset</div>' : ''}
        <button class="lb-nav next" type="button" data-lb-action="next" aria-label="Next file" ${hasNext ? '' : 'disabled'}>${icon('arrowRight')}</button>
      </div>
      <aside class="lb-panel">
        <section class="panel-section">
          <div class="panel-label">${icon('tag')}Tags <span class="panel-label-note" id="lbTagCount">${file.tags.length}</span></div>
          <div id="lbTagEditor"></div>
        </section>
        <section class="panel-section">
          <div class="panel-label">Description <span class="save-state" id="lbSaveState"></span></div>
          <textarea class="desc-input" id="lbDescription" placeholder="Add a note, memory, or context…" spellcheck="true"></textarea>
        </section>
        <section class="panel-section">
          <div class="panel-label">Rating &amp; favorite</div>
          <div class="rating-row">
            <div class="rating-stars">
              ${[1, 2, 3, 4, 5].map((n) => `<button class="rating-star${file.rating >= n ? ' on' : ''}" type="button" data-lb-rating="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">${icon('star')}</button>`).join('')}
            </div>
            <span class="rating-value">${file.rating ? `${file.rating} / 5` : 'Not rated'}</span>
            <div class="fav-line">
              <button class="fav-pill${file.favorite ? ' on' : ''}" type="button" data-lb-action="fav">${icon('star')}<span data-fav-label>${file.favorite ? 'Favorited' : 'Favorite'}</span></button>
            </div>
          </div>
        </section>
        <section class="panel-section">
          <div class="panel-label">${icon('info')}File details</div>
          <dl class="info-list">
            <div class="info-row"><dt>Kind</dt><dd>${esc(meta.label)}${file.ext && file.ext.toUpperCase() !== meta.label.toUpperCase() ? ` · ${esc(file.ext.toUpperCase())}` : ''}</dd></div>
            <div class="info-row"><dt>Size</dt><dd class="mono">${formatBytes(file.size)}</dd></div>
            <div class="info-row"><dt>Dimensions</dt><dd class="mono" id="lbDims">${file.width && file.height ? `${file.width} × ${file.height}` : '—'}</dd></div>
            <div class="info-row"><dt>Modified</dt><dd>${formatDate(file.mtime, { time: true })}</dd></div>
            <div class="info-row"><dt>Added</dt><dd>${formatDate(file.addedAt, { time: true })}</dd></div>
            ${file.folder ? `<div class="info-row"><dt>Folder</dt><dd>${esc(file.folder)}</dd></div>` : ''}
            <div class="info-row"><dt>Path</dt><dd>${esc(file.path)}</dd></div>
          </dl>
        </section>
        <section class="panel-section">
          <div class="panel-label">Actions</div>
          <div class="panel-actions">
            <a class="btn" href="${api.contentUrl(file)}" target="_blank" rel="noopener">${icon('external')}Open original</a>
            <a class="btn" href="${api.downloadUrl(file)}" download>${icon('download')}Download</a>
            <button class="btn" type="button" data-lb-action="move">${icon('folderOpen')}Move to folder</button>
            ${state.me?.isAdmin ? `<button class="btn btn-danger" type="button" data-lb-action="delete">${icon('trash')}Delete file</button>` : ''}
          </div>
        </section>
        <div style="padding:12px 21px 22px;color:var(--ink-3);font-size:10.5px;text-align:center">${index + 1} of ${total} · ${esc(meta.label)}</div>
      </aside>
    </div>`;
}

function stageHTML(file, mode = 'lightbox') {
  const content = api.contentUrl(file);
  if (file.missing) {
    return `<div class="lb-generic">
      <div class="generic-icon" style="color:var(--warn)">${icon('alert')}</div>
      <h3>${esc(file.name)}</h3>
      <p>This file is missing from its folder. Reconnect the drive or restore the file, then rescan the library.</p>
    </div>`;
  }
  if (file.kind === 'image') {
    const src = file.ext === 'gif' ? content : api.previewUrl(file);
    return `<img class="lb-image" id="lbImage" src="${src}" alt="${esc(file.name)}" draggable="false">`;
  }
  if (file.kind === 'audio') {
    return `
      <div class="${mode === 'triage' ? 'triage-audio' : 'lb-audio-card'}">
        <div class="lb-audio-art">${icon('audio')}</div>
        <h3>${esc(file.name)}</h3>
        <p>${esc((file.ext || 'audio').toUpperCase())} · ${formatBytes(file.size)}</p>
        <audio controls preload="metadata" src="${content}"></audio>
      </div>`;
  }
  if (file.kind === 'video') {
    return `<video class="lb-video" controls preload="metadata" src="${content}"></video>`;
  }
  if (file.kind === 'pdf') {
    return `<iframe class="lb-pdf" src="${content}#toolbar=0&navpanes=0" title="${esc(file.name)}" loading="lazy"></iframe>`;
  }
  if (TEXT_PREVIEW_EXTS.has(file.ext)) {
    return `<pre class="lb-text" id="lbText">Loading preview…</pre>`;
  }
  return genericStageHTML(file);
}

function genericStageHTML(file, message) {
  const meta = kindMeta(file.kind);
  return `
    <div class="lb-generic">
      <div class="generic-icon">${icon(meta.icon)}</div>
      <h3>${esc(file.name)}</h3>
      <p>${esc(message || `${(file.ext || 'file').toUpperCase()} · ${formatBytes(file.size)}`)}</p>
      <div class="empty-actions" style="margin-top:0">
        <a class="btn btn-primary" href="${api.contentUrl(file)}" target="_blank" rel="noopener">${icon('external')}Open original</a>
        <a class="btn" href="${api.downloadUrl(file)}" download>${icon('download')}Download</a>
      </div>
    </div>`;
}

async function loadTextPreview(file, target) {
  try {
    const res = await fetch(api.contentUrl(file));
    if (!res.ok) throw new Error('Could not load this file.');
    const text = await res.text();
    const clipped = text.length > 120000 ? `${text.slice(0, 120000)}\n\n… preview truncated …` : text;
    target.textContent = clipped || '(This file is empty.)';
  } catch (err) {
    target.textContent = err.message || 'Could not load this file.';
  }
}

function setLbSaveState(text, flash = false) {
  const el = $('#lbSaveState');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('flash', flash);
  if (flash) {
    setTimeout(() => {
      if (el.textContent === text) {
        el.textContent = '';
        el.classList.remove('flash');
      }
    }, 1600);
  }
}

async function flushLbDescription() {
  if (!state.lightbox) return;
  const lb = state.lightbox;
  if (lb.descTimer) {
    clearTimeout(lb.descTimer);
    lb.descTimer = null;
  }
  if (!lb.descDirty) return;
  const file = lb.file;
  const value = lb.descValue ?? '';
  if (value === file.description) {
    lb.descDirty = false;
    return;
  }
  lb.descDirty = false;
  setLbSaveState('Saving…');
  try {
    await api.patchFile(file.id, { description: value });
    file.description = value;
    setLbSaveState('Saved', true);
  } catch (err) {
    lb.descDirty = true;
    setLbSaveState('Not saved');
    toast(err.message, { type: 'error' });
  }
}

async function setRating(file, value) {
  const next = file.rating === value ? 0 : value;
  const previous = file.rating;
  file.rating = next;
  updateRatingUI(file);
  try {
    await api.patchFile(file.id, { rating: next });
    scheduleStateRefresh();
  } catch (err) {
    file.rating = previous;
    updateRatingUI(file);
    toast(err.message, { type: 'error' });
  }
}

function updateRatingUI(file) {
  if (state.lightbox?.file.id !== file.id) return;
  const overlay = $('.lightbox');
  if (!overlay) return;
  for (const star of $$('[data-lb-rating]', overlay)) {
    star.classList.toggle('on', file.rating >= Number(star.dataset.lbRating));
  }
  const value = $('.rating-value', overlay);
  if (value) value.textContent = file.rating ? `${file.rating} / 5` : 'Not rated';
}

async function lightboxGo(delta) {
  if (!state.lightbox) return;
  await flushLbDescription();
  let target = state.lightbox.index + delta;
  if (target >= state.files.length && state.files.length < state.total) {
    await loadMore();
  }
  if (target < 0 || target >= state.files.length) return;
  const file = state.files[target];
  if (state.lightbox.editor) state.lightbox.editor.destroy();
  if (state.lightbox.descTimer) clearTimeout(state.lightbox.descTimer);
  state.lightbox = { index: target, file, descValue: file.description, descDirty: false };
  renderLightbox();
}

function preloadNeighbours() {
  if (!state.lightbox) return;
  const { index } = state.lightbox;
  for (const target of [index - 1, index + 1]) {
    const file = state.files[target];
    if (file && file.kind === 'image' && file.ext !== 'gif') {
      const img = new Image();
      img.src = api.previewUrl(file);
    }
  }
}

function closeLightbox() {
  if (!state.lightbox) return;
  flushLbDescription();
  if (state.lightbox.descTimer) clearTimeout(state.lightbox.descTimer);
  if (state.lightbox.editor) state.lightbox.editor.destroy();
  const id = state.lightbox.file.id;
  const overlay = $('.lightbox');
  if (overlay) overlay.remove();
  state.lightbox = null;
  const card = dom.gallery.querySelector(`.card[data-id="${id}"]`);
  if (card) card.focus({ preventScroll: true });
  maybeRefreshAfterOverlay();
}

function setupZoom(img) {
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;

  const apply = () => {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    img.classList.toggle('zoomed', scale > 1);
  };
  img.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 0.86;
    const next = Math.min(5, Math.max(1, scale * factor));
    if (next === 1) {
      tx = 0;
      ty = 0;
    }
    scale = next;
    apply();
  }, { passive: false });
  img.addEventListener('dblclick', () => {
    scale = scale > 1 ? 1 : 2.2;
    tx = 0;
    ty = 0;
    apply();
  });
  img.addEventListener('pointerdown', (e) => {
    if (scale <= 1) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    originX = tx;
    originY = ty;
    img.classList.add('dragging');
    img.setPointerCapture(e.pointerId);
  });
  img.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    tx = originX + (e.clientX - startX);
    ty = originY + (e.clientY - startY);
    apply();
  });
  const stop = () => {
    dragging = false;
    img.classList.remove('dragging');
  };
  img.addEventListener('pointerup', stop);
  img.addEventListener('pointercancel', stop);
}

/* ==========================================================================
   Triage flow
   ========================================================================== */

async function openTriage() {
  closeMobileSidebar();
  const filters = {
    ...getFilters(),
    view: 'untagged',
    tags: [],
    tagMode: 'any',
    sort: 'added-asc',
    seed: '',
  };
  try {
    const data = await api.getFiles(filters, { page: 1, limit: 200 });
    state.triage = {
      filters,
      queue: data.files,
      total: data.total,
      index: 0,
      tagged: 0,
      done: data.files.length === 0,
      editor: null,
      draft: null,
    };
    setTriageDraft();
    renderTriage();
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
}

function setTriageDraft() {
  const triage = state.triage;
  if (!triage) return;
  const file = triage.queue[triage.index];
  triage.draft = file ? {
    tagIds: [...file.tags],
    description: file.description || '',
    rating: file.rating || 0,
    favorite: Boolean(file.favorite),
  } : null;
}

function renderTriage() {
  if (!state.triage) return;
  if (state.triage.editor) {
    state.triage.editor.destroy();
    state.triage.editor = null;
  }
  const old = $('.triage');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.className = 'triage';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Tag untagged files');
  overlay.innerHTML = triageShellHTML();
  document.body.appendChild(overlay);

  const triage = state.triage;
  const file = triage.queue[triage.index];
  if (file && !triage.done) {
    const target = $('#triageTagEditor', overlay);
    if (target) {
      triage.editor = createTagEditor({
        getTags: () => state.tags,
        selectedIds: triage.draft.tagIds,
        placeholder: 'Type to add or create a tag…',
        allowCreate: true,
        onCreate: createTagWithFeedback,
        onChange: (ids) => {
          if (!state.triage) return;
          state.triage.draft.tagIds = ids;
          renderTriageSuggestions();
        },
      });
      target.appendChild(triage.editor.el);
    }
    const desc = $('#triageDescription', overlay);
    if (desc) {
      desc.value = triage.draft.description || '';
      desc.addEventListener('input', () => {
        if (state.triage) state.triage.draft.description = desc.value;
      });
    }
    const stageImage = $('#lbImage', overlay);
    if (stageImage) {
      stageImage.addEventListener('error', () => {
        const stage = $('.triage-stage', overlay);
        if (stage) stage.innerHTML = genericStageHTML(file, 'This preview could not be loaded.');
      });
    }
    const textTarget = $('#lbText', overlay);
    if (textTarget) loadTextPreview(file, textTarget);
    renderTriageSuggestions();
  }

  overlay.addEventListener('click', (e) => {
    const suggestion = e.target.closest('[data-triage-tag]');
    if (suggestion) {
      if (state.triage?.editor) state.triage.editor.addById(suggestion.dataset.triageTag);
      return;
    }
    const rating = e.target.closest('[data-triage-rating]');
    if (rating) {
      if (!state.triage) return;
      const value = Number(rating.dataset.triageRating);
      state.triage.draft.rating = state.triage.draft.rating === value ? 0 : value;
      updateTriageRatingUI();
      return;
    }
    const action = e.target.closest('[data-triage-action]');
    if (!action) return;
    const name = action.dataset.triageAction;
    if (name === 'close') closeTriage();
    else if (name === 'save') saveTriage();
    else if (name === 'skip') skipTriage();
    else if (name === 'fav') {
      if (!state.triage) return;
      state.triage.draft.favorite = !state.triage.draft.favorite;
      updateTriageFavUI();
    } else if (name === 'back') closeTriage();
    else if (name === 'continue') continueTriage();
  });

  setTimeout(() => triage.editor?.focus(), 30);
}

function triageShellHTML() {
  const triage = state.triage;
  const total = triage.total || triage.queue.length;
  const progress = triage.done ? 100 : (triage.queue.length ? Math.min(100, (triage.index / triage.queue.length) * 100) : 0);
  const header = `
    <div class="triage-progress"><span style="width:${progress}%"></span></div>
    <header class="triage-head">
      <div class="triage-kicker"><span class="spark">${icon('sparkles')}</span><span>Tagging untagged</span><span class="triage-count">${triage.done ? 'Finished' : `${triage.index + 1} of ${triage.queue.length}${total > triage.queue.length ? ` · ${total} total` : ''}`}</span></div>
      <div class="triage-head-actions">
        <button class="icon-btn" type="button" data-triage-action="close" aria-label="Close triage" title="Close (Esc)">${icon('close')}</button>
      </div>
    </header>`;

  if (triage.done) {
    const untaggedLeft = state.counts?.untagged ?? 0;
    return `${header}
      <div class="triage-empty">
        <div class="empty-icon">${icon('checkCircle')}</div>
        <h2>${triage.tagged ? 'All caught up' : 'Nothing to tag'}</h2>
        <p>${triage.tagged
          ? `You tagged ${triage.tagged} ${plural(triage.tagged, 'file')}. ${untaggedLeft ? `${untaggedLeft} ${plural(untaggedLeft, 'file')} still need tags.` : 'Every file in the queue now has a tag.'}`
          : 'There are no untagged files in this view. Add more files or clear a filter to see more.'}</p>
        <div class="empty-actions">
          <button class="btn btn-primary" type="button" data-triage-action="back">Back to gallery</button>
          ${untaggedLeft ? `<button class="btn" type="button" data-triage-action="continue">${icon('refresh')}Reload queue</button>` : ''}
        </div>
      </div>`;
  }

  const file = triage.queue[triage.index];
  if (!file) {
    return `${header}<div class="triage-empty"><h2>Nothing to tag</h2></div>`;
  }
  const meta = kindMeta(file.kind);
  const stage = stageHTML(file, 'triage');
  return `${header}
    <div class="triage-body">
      <div class="triage-stage">
        ${stage}
        <div class="triage-stage-meta">${esc(meta.label)} · ${formatBytes(file.size)}${file.width && file.height ? ` · ${file.width} × ${file.height}` : ''}</div>
      </div>
      <div class="triage-form-panel">
        <div class="triage-form">
          <h2>${esc(file.name)}</h2>
          <div class="triage-path">${esc(file.path)}</div>
          <div class="triage-field">
            <div class="triage-label">${icon('tag')}Tags <span class="optional">at least one</span></div>
            <div id="triageTagEditor"></div>
            <div id="triageSuggestions"></div>
          </div>
          <div class="triage-field">
            <div class="triage-label">Description <span class="optional">optional</span></div>
            <textarea class="desc-input" id="triageDescription" placeholder="A short note for later…"></textarea>
          </div>
          <div class="triage-field">
            <div class="triage-label">Quick rating</div>
            <div class="rating-row">
              <div class="rating-stars" id="triageStars">
                ${[1, 2, 3, 4, 5].map((n) => `<button class="rating-star${triage.draft.rating >= n ? ' on' : ''}" type="button" data-triage-rating="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">${icon('star')}</button>`).join('')}
              </div>
              <span class="rating-value">${triage.draft.rating ? `${triage.draft.rating} / 5` : 'Not rated'}</span>
              <div class="fav-line">
                <button class="fav-pill${triage.draft.favorite ? ' on' : ''}" type="button" data-triage-action="fav">${icon('star')}<span data-triage-fav-label>${triage.draft.favorite ? 'Favorited' : 'Favorite'}</span></button>
              </div>
            </div>
          </div>
        </div>
        <div class="triage-bottom">
          <div class="triage-actions">
            <button class="btn" type="button" data-triage-action="skip">Skip</button>
            <button class="btn btn-primary btn-save" type="button" data-triage-action="save">${icon('check')}Save &amp; next</button>
          </div>
          <div class="triage-hints"><span><kbd>Ctrl</kbd> + <kbd>Enter</kbd> save</span><span><kbd>→</kbd> skip</span><span><kbd>1</kbd>–<kbd>5</kbd> rate</span><span><kbd>F</kbd> favorite</span></div>
        </div>
      </div>
    </div>`;
}

function renderTriageSuggestions() {
  const target = $('#triageSuggestions');
  if (!target || !state.triage?.draft) return;
  const selected = new Set(state.triage.draft.tagIds);
  const suggestions = sortTagsByRecent(
    [...state.tags].filter((tag) => !selected.has(tag.id) && tag.count > 0),
  ).slice(0, 10);
  target.innerHTML = suggestions.length
    ? `${state.triage.draft.tagIds.length === 0 ? '<div class="suggest-label">Recent tags</div>' : '<div class="suggest-label">Add another</div>'}
       <div class="suggestions-row">${suggestions.map((tag) => `<button class="suggest-chip" type="button" data-triage-tag="${tag.id}" style="--tag:${tag.color}"><span class="tag-dot"></span>${esc(tag.name)}<span style="color:var(--ink-3)">${tag.count}</span></button>`).join('')}</div>`
    : '';
}

function updateTriageRatingUI() {
  if (!state.triage) return;
  const stars = $$('#triageStars [data-triage-rating]');
  for (const star of stars) star.classList.toggle('on', state.triage.draft.rating >= Number(star.dataset.triageRating));
  const value = $('.triage-form .rating-value');
  if (value) value.textContent = state.triage.draft.rating ? `${state.triage.draft.rating} / 5` : 'Not rated';
}

function updateTriageFavUI() {
  if (!state.triage) return;
  const pill = $('[data-triage-action="fav"]');
  if (pill) pill.classList.toggle('on', state.triage.draft.favorite);
  const label = $('[data-triage-fav-label]');
  if (label) label.textContent = state.triage.draft.favorite ? 'Favorited' : 'Favorite';
}

async function saveTriage() {
  if (!state.triage || state.triage.done) return;
  const triage = state.triage;
  if (!triage.draft.tagIds.length) {
    toast('Add at least one tag, or skip this file.', { type: 'warn' });
    triage.editor?.focus();
    return;
  }
  const file = triage.queue[triage.index];
  const saveBtn = $('[data-triage-action="save"]');
  if (saveBtn) saveBtn.disabled = true;
  try {
    await api.patchFile(file.id, {
      tags: triage.draft.tagIds,
      description: triage.draft.description,
      rating: triage.draft.rating,
      favorite: triage.draft.favorite,
    });
    file.tags = [...triage.draft.tagIds];
    file.description = triage.draft.description;
    file.rating = triage.draft.rating;
    file.favorite = triage.draft.favorite;
    triage.tagged++;
    updateCard(file);
    state.pendingRefresh = true;
    await refreshState().catch(() => {});
    advanceTriage();
  } catch (err) {
    toast(err.message, { type: 'error' });
    if (saveBtn) saveBtn.disabled = false;
  }
}

function skipTriage() {
  if (!state.triage || state.triage.done) return;
  advanceTriage();
}

function advanceTriage() {
  const triage = state.triage;
  triage.index++;
  if (triage.index >= triage.queue.length) triage.done = true;
  setTriageDraft();
  renderTriage();
}

async function continueTriage() {
  if (!state.triage) return;
  const tagged = state.triage.tagged;
  try {
    const data = await api.getFiles(state.triage.filters, { page: 1, limit: 200 });
    state.triage.queue = data.files;
    state.triage.total = data.total;
    state.triage.index = 0;
    state.triage.done = data.files.length === 0;
    state.triage.tagged = tagged;
    setTriageDraft();
    renderTriage();
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
}

function closeTriage() {
  if (!state.triage) return;
  if (state.triage.editor) state.triage.editor.destroy();
  const overlay = $('.triage');
  if (overlay) overlay.remove();
  state.triage = null;
  maybeRefreshAfterOverlay();
}

async function maybeRefreshAfterOverlay() {
  if (!state.lightbox && !state.triage && !state.modal && state.pendingRefresh) {
    state.pendingRefresh = false;
    try {
      await refreshState();
      await reloadPreservingScroll();
    } catch {
      // A later poll will catch up.
    }
  }
}

/* ==========================================================================
   Modals: bulk tagging, tag manager, settings
   ========================================================================== */

function openModal({ title, subtitle = '', body = '', footer = '', wide = false, className = '', onClose = null }) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const modal = document.createElement('div');
  modal.className = `modal${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.innerHTML = `
    <div class="modal-head">
      <div><h2></h2>${subtitle ? '<p></p>' : ''}</div>
      <button class="icon-btn" type="button" data-modal-close aria-label="Close">${icon('close')}</button>
    </div>
    <div class="modal-body"></div>
    ${footer ? '<div class="modal-foot"></div>' : ''}`;
  $('h2', modal).textContent = title;
  if (subtitle) $('.modal-head p', modal).textContent = subtitle;
  $('.modal-body', modal).innerHTML = body;
  if (footer) $('.modal-foot', modal).innerHTML = footer;
  backdrop.appendChild(modal);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-modal-close]')) closeModal();
  });
  document.body.appendChild(backdrop);
  state.modal = { backdrop, modal, onClose };
  setTimeout(() => {
    const focusable = modal.querySelector('.modal-body input, .modal-body textarea, .modal-body select, .modal-body button, .modal-head button');
    focusable?.focus();
  }, 30);
  return {
    backdrop,
    modal,
    body: $('.modal-body', modal),
    footer: footer ? $('.modal-foot', modal) : null,
    close: closeModal,
  };
}

function closeModal() {
  if (!state.modal) return;
  const { backdrop, onClose } = state.modal;
  const previous = document.activeElement;
  if (state.bulkEditor) {
    state.bulkEditor.destroy();
    state.bulkEditor = null;
  }
  backdrop.remove();
  state.modal = null;
  if (previous && previous.focus) {
    try { previous.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  if (onClose) onClose();
  maybeRefreshAfterOverlay();
}

function openBulkTag() {
  if (!state.selection.size) return;
  const ids = [...state.selection];
  const localTagIds = new Set();
  const modal = openModal({
    title: `Tag ${ids.length.toLocaleString()} ${plural(ids.length, 'file')}`,
    subtitle: 'The tags you choose will be added to every selected file.',
    body: `
      <div id="bulkEditor"></div>
      <div id="bulkSuggestions"></div>
      <p class="field-hint" style="margin-top:14px">Tip: type a new name and press Enter to create a tag on the fly.</p>`,
    footer: `
      <span class="foot-note">${ids.length.toLocaleString()} selected</span>
      <button class="btn" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="bulkApply">${icon('check')}Apply tags</button>`,
    onClose: () => { state.bulkEditor = null; },
  });

  const renderSuggestions = () => {
    const target = $('#bulkSuggestions');
    if (!target) return;
    const suggestions = sortTagsByRecent(
      [...state.tags].filter((tag) => !localTagIds.has(tag.id) && tag.count > 0),
    ).slice(0, 10);
    target.innerHTML = suggestions.length
      ? `<div class="suggest-label">Recent tags</div><div class="suggestions-row">${suggestions.map((tag) => `<button class="suggest-chip" type="button" data-bulk-tag="${tag.id}" style="--tag:${tag.color}"><span class="tag-dot"></span>${esc(tag.name)}<span style="color:var(--ink-3)">${tag.count}</span></button>`).join('')}</div>`
      : '';
  };

  const editor = createTagEditor({
    getTags: () => state.tags,
    selectedIds: [],
    placeholder: 'Add tags to the selection…',
    allowCreate: true,
    onCreate: createTagWithFeedback,
    onChange: (next) => {
      localTagIds.clear();
      for (const id of next) localTagIds.add(id);
      renderSuggestions();
    },
  });
  state.bulkEditor = editor;
  $('#bulkEditor').appendChild(editor.el);
  renderSuggestions();
  setTimeout(() => editor.focus(), 50);

  $('#bulkSuggestions').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bulk-tag]');
    if (btn) editor.addById(btn.dataset.bulkTag);
  });

  $('#bulkApply').addEventListener('click', async () => {
    if (!localTagIds.size) {
      toast('Choose at least one tag to apply.', { type: 'warn' });
      editor.focus();
      return;
    }
    const button = $('#bulkApply');
    button.disabled = true;
    try {
      await api.bulk({ ids, addTags: [...localTagIds] });
      const tags = [...localTagIds].map((id) => state.tagMap.get(id)).filter(Boolean);
      for (const file of state.files) {
        if (!state.selection.has(file.id)) continue;
        file.tags = [...new Set([...file.tags, ...tags.map((t) => t.id)])];
      }
      state.selection.clear();
      renderSelectionBar();
      closeModal();
      await refreshState();
      await reloadPreservingScroll();
      toast(`Added ${tags.length} ${plural(tags.length, 'tag')} to ${ids.length} ${plural(ids.length, 'file')}.`, { type: 'success' });
    } catch (err) {
      toast(err.message, { type: 'error' });
      button.disabled = false;
    }
  });
}

function flattenFolders(nodes = state.folderTree, depth = 0, out = []) {
  for (const node of nodes) {
    out.push({ path: node.path, name: node.name, total: node.total || 0, depth });
    flattenFolders(node.children || [], depth + 1, out);
  }
  return out;
}

function openNewFolderDialog() {
  const current = state.filters.folder === '.' ? '' : state.filters.folder;
  const folders = flattenFolders();
  const parentOptions = [{ path: '', name: 'Gallery root', depth: 0 }, ...folders];
  const initialParent = parentOptions.some((folder) => folder.path === current) ? current : '';

  const modal = openModal({
    title: 'New folder',
    subtitle: 'Folders appear in the sidebar. Nothing is moved or deleted.',
    body: `
      <div class="field">
        <label class="field-label" for="newFolderParent">Create inside</label>
        <select class="text-input" id="newFolderParent">
          ${parentOptions.map((folder) => `<option value="${esc(folder.path)}"${folder.path === initialParent ? ' selected' : ''}>${'&nbsp;&nbsp;'.repeat(folder.depth)}${esc(folder.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="newFolderName">Folder name</label>
        <input class="text-input" id="newFolderName" type="text" maxlength="120" autocomplete="off" placeholder="e.g. session-notes">
        <div class="field-hint">Names cannot contain \\ / : * ? " &lt; &gt; | and cannot start with a dot.</div>
      </div>`,
    footer: `
      <button class="btn" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="createFolderBtn">${icon('plus')}Create folder</button>`,
  });

  const nameInput = $('#newFolderName');
  const parentSelect = $('#newFolderParent');
  const createBtn = $('#createFolderBtn');

  const create = async () => {
    if (createBtn.disabled) return;
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      return;
    }
    createBtn.disabled = true;
    try {
      const result = await api.createFolder(parentSelect.value, name);
      closeModal();
      // Make sure a collapsed parent is expanded so the new folder is visible.
      const parts = result.folder.split('/');
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        state.collapsedFolders.delete(acc);
      }
      await refreshState();
      toast(`Created folder “${result.name}”.`, { type: 'success' });
    } catch (err) {
      toast(err.message, { type: 'error' });
      createBtn.disabled = false;
      nameInput.focus();
      nameInput.select();
    }
  };

  createBtn.addEventListener('click', create);
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      create();
    }
  });
  setTimeout(() => nameInput.focus(), 60);
}

function openMoveFolderDialog(folderPath) {
  if (!state.me?.isAdmin) {
    toast('Administrator access is required.', { type: 'error' });
    return;
  }
  const sourceName = folderPath.split('/').pop();
  const currentParent = folderPath.includes('/')
    ? folderPath.slice(0, folderPath.lastIndexOf('/'))
    : '';
  const destinations = [
    { path: '', name: 'Gallery root', depth: 0 },
    ...flattenFolders(),
  ].filter((folder) => folder.path !== folderPath
    && !folder.path.startsWith(`${folderPath}/`)
    && folder.path !== currentParent);

  if (!destinations.length) {
    toast('There is nowhere to move this folder. Create another folder first.', { type: 'warn' });
    return;
  }

  const preferred = destinations.find((folder) => folder.path === '') || destinations[0];
  openModal({
    title: 'Move folder',
    subtitle: folderPath,
    body: `
      <div class="field">
        <label class="field-label" for="moveFolderParent">Move inside</label>
        <select class="text-input" id="moveFolderParent">
          ${destinations.map((folder) => `<option value="${esc(folder.path)}"${folder.path === preferred.path ? ' selected' : ''}>${'&nbsp;&nbsp;'.repeat(folder.depth)}${esc(folder.name)}</option>`).join('')}
        </select>
        <div class="field-hint">The folder and everything inside it will move. Tags, descriptions, ratings, favorites and file hashes stay attached.</div>
      </div>
      <div class="move-destination" id="moveFolderDestination"></div>`,
    footer: `
      <button class="btn" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="moveFolderBtn">${icon('moveFolder')}Move folder</button>`,
  });

  const select = $('#moveFolderParent');
  const destination = $('#moveFolderDestination');
  const moveBtn = $('#moveFolderBtn');
  const renderDestination = () => {
    const parent = select.value;
    destination.textContent = `New path: ${parent ? `${parent}/${sourceName}` : sourceName}`;
  };
  renderDestination();
  select.addEventListener('change', renderDestination);

  const move = async () => {
    if (moveBtn.disabled) return;
    const targetParent = select.value;
    moveBtn.disabled = true;
    moveBtn.innerHTML = '<span class="spinner"></span>Moving…';
    try {
      const result = await api.moveFolder(folderPath, targetParent);
      closeModal();
      const parts = result.folder.split('/');
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        state.collapsedFolders.delete(acc);
      }
      const current = state.filters.folder;
      const affected = current === folderPath || current.startsWith(`${folderPath}/`);
      await refreshState();
      if (affected) {
        const suffix = current.slice(folderPath.length);
        changeFilters({ view: 'all', folder: `${result.folder}${suffix}` }, { scroll: true });
      } else {
        await reloadPreservingScroll();
      }
      const where = targetParent ? `“${targetParent}”` : 'the gallery root';
      toast(`Moved “${sourceName}” to ${where}.`, { type: 'success' });
    } catch (err) {
      toast(err.message, { type: 'error' });
      moveBtn.disabled = false;
      moveBtn.innerHTML = `${icon('moveFolder')}Move folder`;
    }
  };
  moveBtn.addEventListener('click', move);
}

function openDeleteFolderDialog(folderPath) {
  if (!state.me?.isAdmin) {
    toast('Administrator access is required.', { type: 'error' });
    return;
  }
  const folderName = folderPath.split('/').pop();
  const modal = openModal({
    title: 'Delete folder',
    subtitle: folderPath,
    body: '<div class="members-loading"><span class="spinner"></span>Checking folder…</div>',
    footer: `
      <button class="btn" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-danger" type="button" id="deleteFolderBtn" disabled>${icon('trash')}Delete folder</button>`,
  });
  const body = modal.body;
  const deleteBtn = $('#deleteFolderBtn');

  const finishDelete = async (stats) => {
    deleteBtn.disabled = true;
    deleteBtn.innerHTML = '<span class="spinner"></span>Deleting…';
    try {
      const result = await api.deleteFolder(folderPath, !stats.empty);
      closeModal();
      state.selection.clear();
      state.anchorId = null;
      renderSelectionBar();
      const currentFolder = state.filters.folder;
      const deletedPath = folderPath;
      const filtersDeletedFolder = currentFolder === deletedPath
        || (currentFolder !== '' && currentFolder.startsWith(`${deletedPath}/`));
      await refreshState();
      if (filtersDeletedFolder) {
        const parent = deletedPath.includes('/') ? deletedPath.slice(0, deletedPath.lastIndexOf('/')) : '';
        changeFilters({ view: 'all', folder: parent }, { scroll: true });
      } else {
        await reloadPreservingScroll();
      }
      const suffix = result.files || result.dirs
        ? ` Removed ${result.files} ${plural(result.files, 'file')} and ${result.dirs} ${plural(result.dirs, 'subfolder')}.`
        : '';
      toast(`Deleted folder “${folderName}”.${suffix}`, { type: 'success', timeout: 4500 });
    } catch (err) {
      toast(err.message, { type: 'error' });
      deleteBtn.disabled = false;
      deleteBtn.innerHTML = `${icon('trash')}Delete folder`;
    }
  };

  const render = (stats) => {
    if (stats.empty) {
      body.innerHTML = `
        <div class="delete-folder-summary">
          <span class="delete-folder-icon">${icon('folderOpen')}</span>
          <div>
            <div class="delete-folder-title">${esc(folderPath)}</div>
            <div class="delete-folder-sub">Empty folder</div>
          </div>
        </div>
        <p class="folder-delete-copy">This removes only the empty folder. No files will be deleted.</p>`;
      deleteBtn.disabled = false;
      deleteBtn.innerHTML = `${icon('trash')}Delete folder`;
      deleteBtn.onclick = () => finishDelete(stats);
      return;
    }

    body.innerHTML = `
      <div class="delete-folder-summary">
        <span class="delete-folder-icon danger">${icon('alert')}</span>
        <div>
          <div class="delete-folder-title">${esc(folderPath)}</div>
          <div class="delete-folder-sub">${stats.files.toLocaleString()} ${plural(stats.files, 'file')} · ${stats.dirs.toLocaleString()} ${plural(stats.dirs, 'subfolder')} · ${formatBytes(stats.size)}</div>
        </div>
      </div>
      <div class="folder-delete-warning">
        <strong>This permanently deletes the folder and everything inside it.</strong>
        Hidden or unindexed files are included. Files are not sent to a recycle bin, and tags or favorites for deleted files are removed.
      </div>
      <label class="danger-check">
        <input type="checkbox" id="deleteFolderAck">
        <span>I understand that all files in this folder and its subfolders will be permanently deleted.</span>
      </label>
      <div class="field" style="margin-top:14px">
        <label class="field-label" for="deleteFolderConfirm">Type <strong>${esc(folderName)}</strong> to confirm</label>
        <input class="text-input" id="deleteFolderConfirm" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(folderName)}">
      </div>`;

    const ack = $('#deleteFolderAck');
    const confirm = $('#deleteFolderConfirm');
    deleteBtn.innerHTML = `${icon('trash')}Delete folder and contents`;
    const update = () => {
      deleteBtn.disabled = !(ack.checked && confirm.value.trim().toLowerCase() === folderName.toLowerCase());
    };
    ack.addEventListener('change', update);
    confirm.addEventListener('input', update);
    update();
    deleteBtn.onclick = () => {
      if (deleteBtn.disabled) return;
      finishDelete(stats);
    };
  };

  api.inspectFolder(folderPath)
    .then(render)
    .catch((err) => {
      body.innerHTML = `<div class="folder-delete-warning">${esc(err.message || 'Could not inspect this folder.')}</div>`;
      deleteBtn.disabled = true;
    });
}

function openMoveDialog(ids, { fromLightbox = false } = {}) {
  const uniqueIds = [...new Set((ids || []).filter(Boolean))];
  if (!uniqueIds.length) return;
  let target = state.filters.folder === '.' ? '' : state.filters.folder;
  const folders = flattenFolders();
  const allDestinations = [{ path: '', name: 'Gallery root', depth: 0 }, ...folders];
  if (!allDestinations.some((folder) => folder.path === target)) target = '';

  const modal = openModal({
    title: `Move ${uniqueIds.length.toLocaleString()} ${plural(uniqueIds.length, 'file')}`,
    subtitle: 'Tags, descriptions, ratings and favorites stay attached to each file.',
    body: `
      <div class="move-toolbar">
        <div class="field-label" style="margin:0">Destination</div>
        <button class="btn btn-sm" type="button" data-move-action="toggle-new">${icon('plus')}New folder</button>
      </div>
      <div class="move-list" id="moveList" role="radiogroup" aria-label="Destination folder"></div>
      <div class="move-destination" id="moveDestination"></div>
      <div class="new-folder-inline" id="moveNewFolder" hidden>
        <div class="move-new-label" id="moveNewLabel">New folder</div>
        <div class="move-new-controls">
          <input class="text-input" id="moveNewFolderName" type="text" maxlength="120" autocomplete="off" placeholder="Folder name">
          <button class="btn btn-sm btn-primary" type="button" data-move-action="create-folder">Create</button>
          <button class="btn btn-sm" type="button" data-move-action="cancel-folder">Cancel</button>
        </div>
      </div>
      <p class="field-hint">If a filename already exists at the destination, a numbered suffix will be added.</p>`,
    footer: `
      <span class="foot-note">${uniqueIds.length.toLocaleString()} selected</span>
      <button class="btn" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-primary" type="button" id="moveApply">${icon('folderOpen')}Move here</button>`,
  });

  const listEl = $('#moveList');
  const destinationEl = $('#moveDestination');
  const newFolderBox = $('#moveNewFolder');
  const newFolderName = $('#moveNewFolderName');
  const newFolderLabel = $('#moveNewLabel');
  const applyBtn = $('#moveApply');

  const destinationLabel = (path) => path || 'Gallery root';

  const renderRows = () => {
    const destinations = [{ path: '', name: 'Gallery root', total: state.rootFiles || 0, depth: 0 }, ...flattenFolders()];
    listEl.innerHTML = destinations.map((folder) => `
      <label class="move-row${folder.path === target ? ' selected' : ''}" data-move-path="${esc(folder.path)}" style="padding-left:${10 + folder.depth * 16}px">
        <input type="radio" name="moveDestination" value="${esc(folder.path)}"${folder.path === target ? ' checked' : ''}>
        ${icon(folder.path === target ? 'folderOpen' : 'folder')}
        <span class="move-name">${esc(folder.name)}</span>
        <span class="move-count">${folder.total || 0}</span>
      </label>`).join('');
    destinationEl.textContent = `Destination: ${destinationLabel(target)}`;
    newFolderLabel.textContent = `New folder inside ${destinationLabel(target)}`;
  };

  const selectTarget = (next) => {
    target = next;
    renderRows();
  };

  const showInline = () => {
    newFolderBox.hidden = false;
    renderRows();
    setTimeout(() => newFolderName.focus(), 30);
  };

  const hideInline = () => {
    newFolderBox.hidden = true;
    newFolderName.value = '';
  };

  const createFolder = async () => {
    const btn = $('[data-move-action="create-folder"]');
    if (btn.disabled) return;
    const name = newFolderName.value.trim();
    if (!name) {
      newFolderName.focus();
      return;
    }
    btn.disabled = true;
    try {
      const result = await api.createFolder(target, name);
      await refreshState();
      target = result.folder;
      hideInline();
      renderRows();
      toast(`Created folder “${result.name}”.`, { type: 'success', timeout: 2200 });
    } catch (err) {
      toast(err.message, { type: 'error' });
    } finally {
      btn.disabled = false;
      if (!newFolderBox.hidden) newFolderName.focus();
    }
  };

  listEl.addEventListener('change', (e) => {
    const radio = e.target.closest('input[name="moveDestination"]');
    if (radio) selectTarget(radio.value);
  });

  modal.body.addEventListener('click', (e) => {
    const action = e.target.closest('[data-move-action]');
    if (!action) return;
    const name = action.dataset.moveAction;
    if (name === 'toggle-new') {
      if (newFolderBox.hidden) showInline();
      else hideInline();
    } else if (name === 'cancel-folder') {
      hideInline();
    } else if (name === 'create-folder') {
      createFolder();
    }
  });

  newFolderName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      createFolder();
    }
  });

  applyBtn.addEventListener('click', async () => {
    applyBtn.disabled = true;
    applyBtn.innerHTML = '<span class="spinner"></span>Moving…';
    try {
      const result = await api.moveFiles(uniqueIds, target);
      if (!result.movedCount && result.errors.length) {
        toast(result.errors[0].error, { type: 'error' });
        applyBtn.disabled = false;
        applyBtn.innerHTML = `${icon('folderOpen')}Move here`;
        return;
      }
      closeModal();
      if (state.lightbox) closeLightbox();
      state.selection.clear();
      state.anchorId = null;
      renderSelectionBar();
      await refreshState();
      await reloadPreservingScroll();
      if (!result.movedCount && !result.errors.length) {
        toast('Those files are already in that folder.', { type: 'info' });
      } else if (result.errors.length) {
        const first = result.errors[0];
        toast(`${result.movedCount} moved, ${result.errors.length} failed. ${first.error}`, { type: 'error', timeout: 7000 });
      } else {
        const extra = result.renamedCount ? ` ${result.renamedCount} ${plural(result.renamedCount, 'file')} renamed to avoid a duplicate name.` : '';
        toast(`Moved ${result.movedCount} ${plural(result.movedCount, 'file')} to ${destinationLabel(target)}.${extra}`, { type: 'success', timeout: 4500 });
      }
    } catch (err) {
      toast(err.message, { type: 'error' });
      applyBtn.disabled = false;
      applyBtn.innerHTML = `${icon('folderOpen')}Move here`;
    }
  });

  renderRows();
}

function openTagManager() {
  const local = { search: '', mergeFrom: null, busy: false };
  const modal = openModal({
    title: 'Manage tags',
    subtitle: 'Rename, recolor, merge or delete tags across the whole library.',
    wide: true,
    body: `
      <div class="new-tag-box">
        <input class="text-input" id="newTagName" type="text" placeholder="New tag name…" maxlength="60" autocomplete="off">
        <input class="color-input" id="newTagColor" type="color" value="${TAG_COLORS[state.tags.length % TAG_COLORS.length]}" aria-label="New tag color">
        <button class="btn btn-primary" type="button" id="createTagBtn">${icon('plus')}Add</button>
      </div>
      <div class="tag-manage-toolbar">
        <input class="text-input" id="tagSearch" type="search" placeholder="Filter tags…" autocomplete="off">
      </div>
      <div class="tag-manage-list" id="tagManageList"></div>
      <p class="field-hint" style="margin-top:16px">Deleting a tag removes it from every file. Merging moves its files to the target tag and deletes the source tag.</p>`,
    footer: `<span class="foot-note">${state.tags.length} ${plural(state.tags.length, 'tag')}</span><button class="btn" type="button" data-modal-close>Done</button>`,
  });

  const list = () => $('#tagManageList');

  const renderList = () => {
    const target = list();
    if (!target) return;
    const q = local.search.trim().toLowerCase();
    const tags = [...state.tags]
      .filter((tag) => !q || tag.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!tags.length) {
      target.innerHTML = `<div class="tag-manage-empty">${q ? 'No tags match that filter.' : 'No tags yet. Create one above, or tag a file.'}</div>`;
      return;
    }
    target.innerHTML = tags.map((tag) => {
      const merging = local.mergeFrom === tag.id;
      const others = [...state.tags].filter((t) => t.id !== tag.id).sort((a, b) => a.name.localeCompare(b.name));
      return `
        <div class="tag-manage-row" data-tag-id="${tag.id}">
          <input class="color-input" type="color" value="${tag.color}" data-tag-action="color" aria-label="Color for ${esc(tag.name)}">
          <input class="name-input" type="text" value="${esc(tag.name)}" maxlength="60" data-tag-action="rename" aria-label="Tag name">
          <span class="tag-manage-count">${tag.count || 0}</span>
          <div class="tag-manage-actions">
            <button class="icon-btn" type="button" data-tag-action="merge" title="Merge into another tag" aria-label="Merge tag">${icon('merge')}</button>
            <button class="icon-btn danger" type="button" data-tag-action="delete" title="Delete tag" aria-label="Delete tag">${icon('trash')}</button>
          </div>
          ${merging ? `<div class="merge-row">
            <span>Merge into</span>
            <select id="mergeTarget">
              ${others.map((t) => `<option value="${t.id}">${esc(t.name)} (${t.count || 0})</option>`).join('')}
            </select>
            <button class="btn btn-sm btn-primary" type="button" data-tag-action="merge-confirm">Merge</button>
            <button class="btn btn-sm" type="button" data-tag-action="merge-cancel">Cancel</button>
          </div>` : ''}
        </div>`;
    }).join('');
    if (local.mergeFrom) {
      const sel = $('#mergeTarget');
      if (sel) sel.focus();
    }
  };

  const refreshAndRender = async () => {
    try {
      await refreshState();
      renderList();
      const count = $('.modal-foot .foot-note');
      if (count) count.textContent = `${state.tags.length} ${plural(state.tags.length, 'tag')}`;
      const titleSub = $('.modal-head p');
      if (titleSub) titleSub.textContent = 'Rename, recolor, merge or delete tags across the whole library.';
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  };

  const reloadLibrary = async () => {
    try {
      await refreshState();
      if (!state.lightbox && !state.triage) await reloadPreservingScroll();
    } catch {
      // Polling will catch up.
    }
  };

  $('#tagSearch').addEventListener('input', (e) => {
    local.search = e.target.value;
    renderList();
  });

  $('#createTagBtn').addEventListener('click', async () => {
    const nameInput = $('#newTagName');
    const colorInput = $('#newTagColor');
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      return;
    }
    if (local.busy) return;
    local.busy = true;
    try {
      const { tag } = await api.createTag(name, colorInput.value);
      await refreshState();
      nameInput.value = '';
      colorInput.value = TAG_COLORS[state.tags.length % TAG_COLORS.length];
      renderList();
      toast(`Tag “${tag.name}” created.`, { type: 'success', timeout: 2200 });
      nameInput.focus();
    } catch (err) {
      toast(err.message, { type: 'error' });
    } finally {
      local.busy = false;
    }
  });
  $('#newTagName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('#createTagBtn').click();
    }
  });

  list().addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-tag-action]');
    if (!btn) return;
    const row = btn.closest('[data-tag-id]');
    const tag = row ? state.tagMap.get(row.dataset.tagId) : null;
    if (!tag) return;
    const action = btn.dataset.tagAction;
    if (action === 'merge') {
      local.mergeFrom = local.mergeFrom === tag.id ? null : tag.id;
      renderList();
    } else if (action === 'merge-cancel') {
      local.mergeFrom = null;
      renderList();
    } else if (action === 'merge-confirm') {
      const targetId = $('#mergeTarget')?.value;
      if (!targetId) return;
      const targetTag = state.tagMap.get(targetId);
      try {
        await api.mergeTags(tag.id, targetId);
        if (state.filters.tags.includes(tag.id)) {
          state.filters.tags = [...new Set(state.filters.tags.map((id) => (id === tag.id ? targetId : id)))];
        }
        local.mergeFrom = null;
        await refreshAndRender();
        await reloadLibrary();
        toast(`Merged “${tag.name}” into “${targetTag?.name || 'tag'}”.`, { type: 'success' });
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    } else if (action === 'delete') {
      const ok = await confirmDialog({
        title: `Delete “${tag.name}”?`,
        message: `This removes the tag from <strong>${tag.count || 0} ${plural(tag.count || 0, 'file')}</strong>. The files themselves stay in your library.`,
        confirmLabel: 'Delete tag',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteTag(tag.id);
        state.filters.tags = state.filters.tags.filter((id) => id !== tag.id);
        await refreshAndRender();
        await reloadLibrary();
        toast(`Deleted “${tag.name}”.`, { type: 'success' });
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    }
  });

  list().addEventListener('change', async (e) => {
    const input = e.target.closest('[data-tag-action]');
    if (!input) return;
    const row = input.closest('[data-tag-id]');
    const tag = row ? state.tagMap.get(row.dataset.tagId) : null;
    if (!tag) return;
    const action = input.dataset.tagAction;
    if (action === 'color') {
      try {
        await api.updateTag(tag.id, { color: input.value });
        tag.color = input.value;
        scheduleStateRefresh();
        await reloadLibrary();
        toast('Tag color updated.', { type: 'success', timeout: 1800 });
      } catch (err) {
        input.value = tag.color;
        toast(err.message, { type: 'error' });
      }
    } else if (action === 'rename') {
      const name = input.value.trim();
      if (!name || name === tag.name) {
        input.value = tag.name;
        return;
      }
      try {
        const data = await api.updateTag(tag.id, { name });
        tag.name = data.tag.name;
        await refreshState();
        renderList();
        await reloadLibrary();
        toast(`Renamed to “${tag.name}”.`, { type: 'success', timeout: 2000 });
      } catch (err) {
        input.value = tag.name;
        toast(err.message, { type: 'error' });
      }
    }
  });

  list().addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-tag-action="rename"]')) {
      e.preventDefault();
      e.target.blur();
    }
  });

  renderList();
  setTimeout(() => $('#newTagName')?.focus(), 50);
}

function openAccountModal() {
  const me = state.me;
  if (!me) return;
  const modal = openModal({
    title: 'Your profile',
    subtitle: 'Private favorites, shared library.',
    body: `
      <div class="profile-summary">
        <span class="member-avatar big">${esc(userInitials(me.name))}</span>
        <div class="profile-summary-text">
          <div class="profile-name">${esc(me.name)}</div>
          <div class="profile-role">${me.isAdmin ? 'Administrator' : 'Member'}</div>
          <div class="profile-sub">Joined ${formatDate(me.createdAt)}${me.lastLoginAt ? ` · Last sign-in ${formatRelative(me.lastLoginAt)}` : ''}</div>
        </div>
      </div>
      <div class="account-actions">
        ${me.isAdmin ? `<button class="btn" type="button" data-account-action="members">${icon('users')}Manage members</button>` : ''}
        <button class="btn" type="button" data-account-action="signout">${icon('logout')}Sign out</button>
      </div>
      <p class="field-hint">Tags, descriptions and ratings are shared with every member. Favorites are private to your profile.${me.isAdmin ? '' : ' Ask an administrator if you need to reset your password.'}</p>`,
    footer: `<button class="btn" type="button" data-modal-close>Done</button>`,
  });

  modal.body.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-account-action]');
    if (!btn) return;
    if (btn.dataset.accountAction === 'members') {
      openMembersManager();
      return;
    }
    if (btn.dataset.accountAction === 'signout') {
      btn.disabled = true;
      try {
        await api.logout();
        window.location.replace('/login');
      } catch (err) {
        btn.disabled = false;
        toast(err.message, { type: 'error' });
      }
    }
  });
}

function openMembersManager() {
  if (!state.me?.isAdmin) return;
  const modal = openModal({
    title: 'Members',
    subtitle: 'Create profiles and manage access to this private library.',
    wide: true,
    body: `
      <div class="member-form" id="memberForm">
        <div class="member-form-head">
          <div class="field-label" id="memberFormTitle">Add a member</div>
          <span class="member-form-note">Passwords are hashed on the server.</span>
        </div>
        <div class="member-form-grid">
          <div class="field">
            <label class="field-label" for="memberName">Name</label>
            <input class="text-input" id="memberName" type="text" maxlength="40" autocomplete="off">
          </div>
          <div class="field">
            <label class="field-label" for="memberRole">Role</label>
            <select class="text-input" id="memberRole">
              <option value="member">Member</option>
              <option value="admin">Administrator</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="memberPassword">Password</label>
          <input class="text-input" id="memberPassword" type="password" autocomplete="new-password" placeholder="At least 8 characters">
          <div class="field-hint" id="memberPasswordHint">Members can change their favorites, but only administrators can manage profiles.</div>
        </div>
        <div class="member-form-actions">
          <button class="btn btn-primary" type="button" id="memberSave">${icon('plus')}Create member</button>
          <button class="btn" type="button" id="memberCancel" hidden>Cancel</button>
        </div>
      </div>
      <div class="member-list" id="memberList"><div class="members-loading"><span class="spinner"></span>Loading members…</div></div>`,
    footer: `<span class="foot-note" id="memberCount"></span><button class="btn" type="button" data-modal-close>Done</button>`,
  });

  let members = [];
  let editingId = null;
  let busy = false;
  const nameInput = $('#memberName');
  const roleInput = $('#memberRole');
  const passwordInput = $('#memberPassword');
  const saveBtn = $('#memberSave');
  const cancelBtn = $('#memberCancel');
  const formTitle = $('#memberFormTitle');
  const passwordHint = $('#memberPasswordHint');
  const list = $('#memberList');
  const countEl = $('#memberCount');

  const resetForm = () => {
    editingId = null;
    nameInput.value = '';
    passwordInput.value = '';
    roleInput.value = 'member';
    passwordInput.placeholder = 'At least 8 characters';
    formTitle.textContent = 'Add a member';
    passwordHint.textContent = 'Members can change their favorites, but only administrators can manage profiles.';
    saveBtn.innerHTML = `${icon('plus')}Create member`;
    cancelBtn.hidden = true;
  };

  const renderMembers = () => {
    countEl.textContent = `${members.length} ${plural(members.length, 'member')}`;
    if (!members.length) {
      list.innerHTML = '<div class="members-empty">No members yet.</div>';
      return;
    }
    list.innerHTML = members.map((member) => {
      const self = member.id === state.me?.id;
      return `
        <div class="member-row" data-member-id="${member.id}">
          <span class="member-avatar">${esc(userInitials(member.name))}</span>
          <div class="member-main">
            <div class="member-name-line">
              <span class="member-name">${esc(member.name)}</span>
              ${member.isAdmin ? '<span class="role-badge admin">Admin</span>' : '<span class="role-badge">Member</span>'}
              ${self ? '<span class="self-badge">You</span>' : ''}
            </div>
            <div class="member-sub">Joined ${formatDate(member.createdAt, { short: true })} · ${member.lastLoginAt ? `last sign-in ${formatRelative(member.lastLoginAt)}` : 'never signed in'}</div>
          </div>
          <div class="member-actions">
            <button class="icon-btn" type="button" data-member-action="edit" title="Edit ${esc(member.name)}" aria-label="Edit ${esc(member.name)}">${icon('edit')}</button>
            ${self ? '' : `<button class="icon-btn danger" type="button" data-member-action="delete" title="Delete ${esc(member.name)}" aria-label="Delete ${esc(member.name)}">${icon('trash')}</button>`}
          </div>
        </div>`;
    }).join('');
  };

  const loadMembers = async () => {
    try {
      const data = await api.getMembers();
      members = data.members || [];
      renderMembers();
    } catch (err) {
      if (err.status === 403) {
        closeModal();
        toast('Administrator access is required.', { type: 'error' });
      } else {
        list.innerHTML = `<div class="members-empty">${esc(err.message || 'Could not load members.')}</div>`;
      }
    }
  };

  const startEdit = (member) => {
    editingId = member.id;
    nameInput.value = member.name;
    roleInput.value = member.isAdmin ? 'admin' : 'member';
    passwordInput.value = '';
    passwordInput.placeholder = 'New password (leave blank to keep current)';
    formTitle.textContent = `Edit ${member.name}`;
    passwordHint.textContent = 'Leave the password blank to keep the current one. Changing a password signs that member out of other sessions.';
    saveBtn.innerHTML = `${icon('check')}Save changes`;
    cancelBtn.hidden = false;
    nameInput.focus();
    nameInput.select();
  };

  $('#memberForm').addEventListener('click', (e) => {
    if (e.target.closest('#memberCancel')) {
      resetForm();
      renderMembers();
      nameInput.focus();
    }
  });
  $('#memberForm').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.target.matches('select') && !e.target.matches('button')) {
      e.preventDefault();
      saveBtn.click();
    }
  });

  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-member-action]');
    if (!btn) return;
    const row = btn.closest('[data-member-id]');
    const member = members.find((m) => m.id === row?.dataset.memberId);
    if (!member) return;
    if (btn.dataset.memberAction === 'edit') {
      startEdit(member);
    } else if (btn.dataset.memberAction === 'delete') {
      const ok = await confirmDialog({
        title: `Delete ${member.name}?`,
        message: 'This removes the member profile and their private favorites. Files and global tags are not affected.',
        confirmLabel: 'Delete member',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteMember(member.id);
        if (editingId === member.id) resetForm();
        await loadMembers();
        toast(`Deleted ${member.name}.`, { type: 'success' });
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    }
  });

  saveBtn.addEventListener('click', async () => {
    if (busy) return;
    const name = nameInput.value.trim();
    const password = passwordInput.value;
    const isAdmin = roleInput.value === 'admin';
    if (!name) {
      nameInput.focus();
      return;
    }
    if (!editingId && password.length < 8) {
      toast('New members need a password of at least 8 characters.', { type: 'warn' });
      passwordInput.focus();
      return;
    }
    if (editingId && password && password.length < 8) {
      toast('Password must be at least 8 characters.', { type: 'warn' });
      passwordInput.focus();
      return;
    }
    busy = true;
    saveBtn.disabled = true;
    try {
      let result;
      if (editingId) {
        const patch = { name, isAdmin };
        if (password) patch.password = password;
        result = await api.updateMember(editingId, patch);
      } else {
        result = await api.createMember({ name, password, isAdmin });
      }
      await refreshState();
      const wasEditing = Boolean(editingId);
      const wasSelf = Boolean(editingId) && editingId === state.me?.id;
      const demotedSelf = wasSelf && !result.member.isAdmin;
      resetForm();
      if (demotedSelf) {
        closeModal();
        toast('Your role is now Member.', { type: 'info' });
        return;
      }
      await loadMembers();
      toast(wasEditing ? 'Member updated.' : 'Member created.', { type: 'success' });
    } catch (err) {
      toast(err.message, { type: 'error' });
    } finally {
      busy = false;
      saveBtn.disabled = false;
    }
  });

  loadMembers();
}

function openSettings() {
  const counts = state.counts || {};
  const meta = state.meta || {};
  const isAdmin = Boolean(state.me?.isAdmin);
  const lastScan = meta.scan?.finishedAt || meta.lastScan;
  const modal = openModal({
    title: 'Gallery settings',
    subtitle: 'Metadata stays on the gallery server.',
    wide: true,
    body: `
      <div class="settings-grid">
        <div class="settings-card"><div class="settings-label">Library files</div><div class="settings-value">${(counts.all || 0).toLocaleString()}</div><div class="settings-note">${formatBytes(counts.totalSize || 0)} total</div></div>
        <div class="settings-card"><div class="settings-label">Untagged</div><div class="settings-value">${(counts.untagged || 0).toLocaleString()}</div><div class="settings-note">files waiting for a tag</div></div>
        <div class="settings-card"><div class="settings-label">Last scan</div><div class="settings-value" style="font-size:12px">${lastScan ? formatRelative(lastScan) : 'Not yet'}</div><div class="settings-note">${state.watching ? 'Watching for file changes' : 'File watching unavailable'}</div></div>
        <div class="settings-card"><div class="settings-label">Version</div><div class="settings-value" style="font-size:12px">DM Gallery ${esc(meta.version || '1.0.0')}</div><div class="settings-note">${(counts.missing || 0) ? `${counts.missing} missing ${plural(counts.missing, 'file')}` : 'All indexed files present'}</div></div>
      </div>
      <div class="settings-actions">
        <button class="btn" type="button" data-settings-action="rescan">${icon('refresh')}Rescan now</button>
        ${isAdmin ? `<button class="btn" type="button" data-settings-action="members">${icon('users')}Manage members</button>` : ''}
        ${isAdmin ? '<a class="btn" href="/api/backup" download>' + icon('download') + 'Download backup</a>' : ''}
        ${isAdmin && counts.missing ? `<button class="btn btn-danger" type="button" data-settings-action="remove-missing">${icon('trash')}Remove missing entries</button>` : ''}
        ${isAdmin ? `<button class="btn" type="button" data-settings-action="clear-thumbs">${icon('refresh')}Clear thumbnail cache</button>` : ''}
      </div>
      <div class="field" style="margin-top:22px">
        <div class="field-label">Keyboard shortcuts</div>
        <div class="shortcut-list">
          <div class="shortcut-row"><span>Focus search</span><span class="shortcut-keys"><kbd>/</kbd></span></div>
          <div class="shortcut-row"><span>Close dialog</span><span class="shortcut-keys"><kbd>Esc</kbd></span></div>
          <div class="shortcut-row"><span>Lightbox navigation</span><span class="shortcut-keys"><kbd>←</kbd><kbd>→</kbd></span></div>
          <div class="shortcut-row"><span>Triage: save &amp; next</span><span class="shortcut-keys"><kbd>Ctrl</kbd><kbd>Enter</kbd></span></div>
          <div class="shortcut-row"><span>Triage: skip</span><span class="shortcut-keys"><kbd>→</kbd></span></div>
          <div class="shortcut-row"><span>Triage/lightbox: favorite</span><span class="shortcut-keys"><kbd>F</kbd></span></div>
          <div class="shortcut-row"><span>Triage/lightbox: rate</span><span class="shortcut-keys"><kbd>1</kbd>–<kbd>5</kbd></span></div>
        </div>
      </div>
      <p class="about-note">Tags, descriptions and ratings are shared across members. Favorites are private to each member profile.<br>Passwords are hashed on the server, and a daily metadata backup is kept automatically.</p>`,
    footer: `<button class="btn" type="button" data-modal-close>Done</button>`,
  });

  modal.body.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-settings-action]');
    if (!btn) return;
    const action = btn.dataset.settingsAction;
    if (action === 'rescan') {
      try {
        await api.rescan();
        closeModal();
        toast('Rescanning the library…', { type: 'info' });
        setTimeout(pollStatus, 600);
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    } else if (action === 'members') {
      openMembersManager();
    } else if (action === 'remove-missing') {
      const ok = await confirmDialog({
        title: 'Remove missing entries?',
        message: `This forgets <strong>${(counts.missing || 0).toLocaleString()} missing ${plural(counts.missing || 0, 'file')}</strong> and their tags. Files that come back later will be treated as new.<br><br>Only do this if those files are gone for good.`,
        confirmLabel: 'Remove entries',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.removeMissing();
        closeModal();
        await refreshState();
        await reloadPreservingScroll();
        toast(`Removed ${result.removed} missing ${plural(result.removed, 'entry', 'entries')}.`, { type: 'success' });
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    } else if (action === 'clear-thumbs') {
      const ok = await confirmDialog({
        title: 'Clear thumbnail cache?',
        message: 'Thumbnails will be generated again as you browse. Tags and file data are not affected.',
        confirmLabel: 'Clear cache',
      });
      if (!ok) return;
      try {
        const result = await api.clearThumbs();
        toast(`Cleared ${result.removed} cached ${plural(result.removed, 'thumbnail')}.`, { type: 'success' });
        closeModal();
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    }
  });
}

/* ==========================================================================
   Upload & drag-and-drop
   ========================================================================== */

function uploadFolder() {
  return state.filters.folder === '.' ? '' : state.filters.folder;
}

function uploadTargetLabel() {
  const folder = uploadFolder();
  return folder ? `in “${folder}”` : 'to the gallery root';
}

async function uploadFiles(fileList) {
  const files = [...fileList].filter((file) => file && file.size > 0);
  if (!files.length) return;
  if (state.uploading) {
    toast('An upload is already in progress.', { type: 'warn' });
    return;
  }
  state.uploading = true;
  const folder = uploadFolder();
  const progress = toast(`Uploading 1 of ${files.length}…`, { type: 'progress', timeout: 0 });
  let uploaded = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let lastPct = -1;
    progress.update(`Uploading ${i + 1} of ${files.length} · ${file.name}`);
    try {
      await api.upload(file, folder, {
        onProgress: (done, total) => {
          const pct = total ? Math.min(100, Math.floor((done / total) * 100)) : 0;
          if (pct === lastPct) return;
          lastPct = pct;
          progress.update(`Uploading ${i + 1} of ${files.length} · ${file.name} · ${pct}%`);
        },
      });
      uploaded++;
    } catch (err) {
      toast(`Couldn’t upload “${file.name}”: ${err.message}`, { type: 'error' });
    }
  }
  progress.close();
  if (!uploaded) {
    state.uploading = false;
    return;
  }
  toast(`${uploaded} ${plural(uploaded, 'file')} added ${uploadTargetLabel()}. Indexing…`, { type: 'success', timeout: 3200 });
  try {
    await api.rescan();
    setTimeout(pollStatus, 700);
  } catch {
    // The file watcher will pick the files up.
  }
  state.uploading = false;
}

function setDropOverlay(show) {
  dom.dropOverlay.hidden = !show;
  if (show) dom.dropTarget.textContent = `They’ll be added ${uploadTargetLabel()}.`;
}

/* ==========================================================================
   Events
   ========================================================================== */

function bindEvents() {
  dom.menuBtn.addEventListener('click', openMobileSidebar);
  dom.sidebarClose.addEventListener('click', closeMobileSidebar);
  dom.mobileScrim.addEventListener('click', closeMobileSidebar);

  dom.searchInput.addEventListener('input', () => {
    dom.searchClear.hidden = !dom.searchInput.value;
    searchDebounced();
  });
  dom.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (dom.searchInput.value) {
        dom.searchInput.value = '';
        dom.searchClear.hidden = true;
        searchDebounced.cancel();
        applySearch();
      } else {
        dom.searchInput.blur();
      }
    } else if (e.key === 'Enter') {
      searchDebounced.cancel();
      applySearch();
    }
  });
  dom.searchClear.addEventListener('click', () => {
    dom.searchInput.value = '';
    dom.searchClear.hidden = true;
    searchDebounced.cancel();
    applySearch();
    dom.searchInput.focus();
  });

  dom.sortSelect.addEventListener('change', () => {
    state.sort = dom.sortSelect.value;
    localStorage.setItem(LS.sort, state.sort);
    if (state.sort === 'random') state.seed = Math.random().toString(36).slice(2, 10);
    loadFiles({ reset: true, limit: 60, scroll: true });
  });

  dom.columnsSelect.addEventListener('change', () => {
    state.columns = Math.max(3, Math.min(8, Number(dom.columnsSelect.value) || DEFAULT_COLUMNS));
    localStorage.setItem(LS.columns, String(state.columns));
    applyGalleryColumns();
  });

  dom.gridBtn.addEventListener('click', () => setLayout('grid'));
  dom.listBtn.addEventListener('click', () => setLayout('list'));
  dom.themeBtn.addEventListener('click', toggleTheme);
  dom.addBtn.addEventListener('click', () => dom.fileInput.click());
  dom.fileInput.addEventListener('change', () => {
    if (dom.fileInput.files?.length) uploadFiles(dom.fileInput.files);
    dom.fileInput.value = '';
  });
  dom.rescanBtn.addEventListener('click', async () => {
    if (state.scanStatus?.running) return;
    try {
      await api.rescan();
      toast('Rescanning the library…', { type: 'info' });
      setTimeout(pollStatus, 500);
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  });
  dom.settingsBtn.addEventListener('click', openSettings);
  dom.accountBtn.addEventListener('click', openAccountModal);

  dom.folderTiles.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-folder-tile]');
    if (tile) selectFolder(tile.dataset.folderTile);
  });

  dom.sidebarBody.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-side-action]');
    if (!btn) return;
    const action = btn.dataset.sideAction;
    const value = btn.dataset.value;
    if (action === 'view') resetToView(value);
    else if (action === 'kind') selectKind(value);
    else if (action === 'folder') selectFolder(value);
    else if (action === 'tag') toggleTag(value);
    else if (action === 'toggle-folder') {
      if (state.collapsedFolders.has(value)) state.collapsedFolders.delete(value);
      else state.collapsedFolders.add(value);
      renderSidebar();
    } else if (action === 'manage-tags') {
      openTagManager();
    } else if (action === 'new-folder') {
      openNewFolderDialog();
    }
  });

  const folderActionTarget = (target) => {
    const row = target.closest('.folder-row');
    if (!row) return null;
    const anchor = row.querySelector('.folder-name');
    const path = anchor?.dataset.value;
    if (!path || path === '.') return null;
    return { row, anchor, path };
  };

  dom.sidebarBody.addEventListener('contextmenu', (e) => {
    if (!state.me?.isAdmin) return;
    const target = folderActionTarget(e.target);
    if (!target) return;
    e.preventDefault();
    cancelFolderPress();
    openFolderMenu(e.clientX, e.clientY, target.path, target.anchor);
  });

  let pressTimer = 0;
  let pressPoint = null;
  let pressTarget = null;
  let suppressClickUntil = 0;
  function cancelFolderPress() {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = 0;
    }
    pressPoint = null;
    pressTarget = null;
  }

  dom.sidebarBody.addEventListener('pointerdown', (e) => {
    if (!state.me?.isAdmin || e.pointerType === 'mouse' || e.button !== 0) return;
    const target = folderActionTarget(e.target);
    if (!target) return;
    cancelFolderPress();
    pressPoint = { x: e.clientX, y: e.clientY };
    pressTarget = target;
    pressTimer = setTimeout(() => {
      pressTimer = 0;
      if (!pressPoint || !pressTarget) return;
      suppressClickUntil = Date.now() + 800;
      openFolderMenu(pressPoint.x, pressPoint.y, pressTarget.path, pressTarget.anchor);
      pressPoint = null;
      pressTarget = null;
    }, 550);
  });
  dom.sidebarBody.addEventListener('pointermove', (e) => {
    if (!pressPoint || !pressTimer) return;
    if (Math.abs(e.clientX - pressPoint.x) > 10 || Math.abs(e.clientY - pressPoint.y) > 10) {
      cancelFolderPress();
    }
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    dom.sidebarBody.addEventListener(type, cancelFolderPress);
  }
  dom.sidebarBody.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil && e.target.closest('.folder-row')) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = 0;
    }
  }, true);

  dom.viewActions.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view-action]');
    if (!btn) return;
    if (btn.dataset.viewAction === 'triage') openTriage();
    else if (btn.dataset.viewAction === 'settings') openSettings();
  });

  dom.filterBar.addEventListener('click', (e) => {
    const rmTag = e.target.closest('[data-remove-tag]');
    if (rmTag) {
      toggleTag(rmTag.dataset.removeTag);
      return;
    }
    if (e.target.closest('[data-remove-folder]')) {
      changeFilters({ folder: '' }, { scroll: true });
      return;
    }
    if (e.target.closest('[data-remove-kind]')) {
      changeFilters({ kind: '' }, { scroll: true });
      return;
    }
    const mode = e.target.closest('[data-tag-mode]');
    if (mode) {
      changeFilters({ tagMode: mode.dataset.tagMode }, { scroll: false });
      return;
    }
    if (e.target.closest('[data-clear-filters]')) clearAllFilters();
  });

  dom.emptyState.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-empty-action]');
    if (!btn) return;
    const action = btn.dataset.emptyAction;
    if (action === 'retry') boot();
    else if (action === 'add') dom.fileInput.click();
    else if (action === 'rescan') dom.rescanBtn.click();
    else if (action === 'clear') clearAllFilters();
    else if (action === 'view-all') resetToView('all');
    else if (action === 'new-folder') openNewFolderDialog();
  });

  dom.listFooter.addEventListener('click', (e) => {
    if (e.target.closest('[data-footer-action="more"]')) loadMore();
  });

  dom.gallery.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    const card = e.target.closest('.card');
    if (!card) return;
    const id = card.dataset.id;
    if (actionEl) {
      e.preventDefault();
      e.stopPropagation();
      if (actionEl.dataset.action === 'select') {
        toggleSelection(id, { shift: e.shiftKey });
      } else if (actionEl.dataset.action === 'fav') {
        const file = findFile(id);
        if (file) setFavorite(file, !file.favorite);
      }
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      toggleSelection(id, { shift: e.shiftKey });
      return;
    }
    if (e.shiftKey) {
      toggleSelection(id, { shift: true });
      return;
    }
    openLightbox(id);
  });

  dom.gallery.addEventListener('keydown', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      openLightbox(card.dataset.id);
    } else if (e.key === ' ') {
      e.preventDefault();
      toggleSelection(card.dataset.id, { shift: e.shiftKey });
    }
  });

  dom.selectionBar.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-selection-action]');
    if (!btn) return;
    const action = btn.dataset.selectionAction;
    if (action === 'clear') {
      state.selection.clear();
      state.anchorId = null;
      syncSelectionUI();
      renderSelectionBar();
    } else if (action === 'all') {
      selectAllMatching();
    } else if (action === 'tag') {
      openBulkTag();
    } else if (action === 'move') {
      openMoveDialog([...state.selection]);
    } else if (action === 'delete') {
      deleteFilesWithConfirmation([...state.selection]);
    } else if (action === 'fav' || action === 'unfav') {
      const ids = [...state.selection];
      const value = action === 'fav';
      try {
        await api.bulk({ ids, favorite: value });
        for (const file of state.files) if (state.selection.has(file.id)) file.favorite = value;
        state.selection.clear();
        state.anchorId = null;
        syncSelectionUI();
        renderSelectionBar();
        await refreshState();
        if (state.filters.view === 'favorites') await reloadPreservingScroll();
        else for (const file of state.files) updateCard(file);
        toast(`${value ? 'Favorited' : 'Unfavorited'} ${ids.length} ${plural(ids.length, 'file')}.`, { type: 'success', timeout: 2200 });
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
    }
  });

  document.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('resize', () => {
    if (window.innerWidth > 1100) closeMobileSidebar();
    applyGalleryColumns();
  });

  bindDragAndDrop();
}

function onGlobalKeydown(e) {
  if (e.key === 'Escape') {
    if (state.modal) {
      e.preventDefault();
      closeModal();
      return;
    }
    if (state.triage) {
      e.preventDefault();
      closeTriage();
      return;
    }
    if (state.lightbox) {
      e.preventDefault();
      closeLightbox();
      return;
    }
    if (dom.sidebar.classList.contains('open')) {
      closeMobileSidebar();
      return;
    }
    if (document.activeElement === dom.searchInput) dom.searchInput.blur();
    return;
  }

  if (state.lightbox) {
    handleLightboxKey(e);
    return;
  }
  if (state.triage) {
    handleTriageKey(e);
    return;
  }
  if (state.modal) return;
  if (isTyping(e.target)) return;
  if (e.key === '/') {
    e.preventDefault();
    dom.searchInput.focus();
    dom.searchInput.select();
  }
}

function handleLightboxKey(e) {
  if (!state.lightbox) return;
  const typing = isTyping(e.target);
  if (typing) return;
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    lightboxGo(-1);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    lightboxGo(1);
  } else if (e.key.toLowerCase() === 'f') {
    e.preventDefault();
    setFavorite(state.lightbox.file, !state.lightbox.file.favorite);
  } else if (e.key.toLowerCase() === 't') {
    e.preventDefault();
    state.lightbox.editor?.focus();
  } else if (/^[1-5]$/.test(e.key)) {
    e.preventDefault();
    setRating(state.lightbox.file, Number(e.key));
  } else if (e.key === '0') {
    e.preventDefault();
    setRating(state.lightbox.file, 0);
  }
}

function handleTriageKey(e) {
  if (!state.triage) return;
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    saveTriage();
    return;
  }
  if (isTyping(e.target)) return;
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    skipTriage();
  } else if (e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (state.triage.draft) {
      state.triage.draft.favorite = !state.triage.draft.favorite;
      updateTriageFavUI();
    }
  } else if (e.key.toLowerCase() === 't') {
    e.preventDefault();
    state.triage.editor?.focus();
  } else if (/^[1-5]$/.test(e.key) && state.triage.draft) {
    e.preventDefault();
    state.triage.draft.rating = Number(e.key);
    updateTriageRatingUI();
  } else if (e.key === '0' && state.triage.draft) {
    e.preventDefault();
    state.triage.draft.rating = 0;
    updateTriageRatingUI();
  }
}

function isTyping(el) {
  if (!el) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

function openMobileSidebar() {
  dom.sidebar.classList.add('open');
  dom.mobileScrim.classList.add('open');
}

function closeMobileSidebar() {
  dom.sidebar.classList.remove('open');
  dom.mobileScrim.classList.remove('open');
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(LS.theme, theme);
  updateThemeButton();
}

function toggleTheme() {
  applyTheme(state.theme === 'dark' ? 'light' : 'dark');
}

function updateThemeButton() {
  dom.themeBtn.innerHTML = icon(state.theme === 'dark' ? 'sun' : 'moon');
  dom.themeBtn.title = state.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
}

function setLayout(layout) {
  state.layout = layout === 'list' ? 'list' : 'grid';
  localStorage.setItem(LS.layout, state.layout);
  dom.gridBtn.classList.toggle('active', state.layout === 'grid');
  dom.listBtn.classList.toggle('active', state.layout === 'list');
  dom.columnsWrap.hidden = state.layout !== 'grid';
  dom.gallery.className = `gallery ${state.layout}`;
  applyGalleryColumns();
}

function applyGalleryColumns() {
  let columns = state.columns;
  const width = window.innerWidth;
  if (width < 700) columns = 2;
  else if (width < 1000) columns = Math.min(columns, 4);
  dom.gallery.style.setProperty('--gallery-cols', String(columns));
}

function bindDragAndDrop() {
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    setDropOverlay(true);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) setDropOverlay(false);
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    setDropOverlay(false);
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) uploadFiles(files);
  });
  window.addEventListener('dragend', () => {
    depth = 0;
    setDropOverlay(false);
  });
}

init();
