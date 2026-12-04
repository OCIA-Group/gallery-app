/* Shared UI primitives: icons, formatting, toasts, dialogs, tag editor. */

const ICONS = {
  aperture: '<circle cx="12" cy="12" r="10"/><path d="m14.31 8 5.74 9.94"/><path d="M9.69 8h11.48"/><path d="M7.38 12l5.74-9.94"/><path d="M9.69 16 3.95 6.06"/><path d="M14.31 16H2.83"/><path d="m16.62 12-5.74 9.94"/>',
  home: '<path d="m3 10.5 9-7.5 9 7.5"/><path d="M5.5 9.5V21h13V9.5"/><path d="M9.5 21v-6h5v6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.4-3.4"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  video: '<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  pdf: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  document: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8M8 17h5"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2A2 2 0 0 0 11.93 6H18a2 2 0 0 1 2 2v2"/>',
  moveFolder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M9 13h7m0 0-3-3m3 3-3 3"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronUp: '<path d="m6 15 6-6 6 6"/>',
  tags: '<path d="M9 5H2v7l6.29 6.29c.94.94 2.48.94 3.42 0l3.58-3.58c.94-.94.94-2.48 0-3.42L9 5Z"/><path d="M6 9.01V9"/><path d="m15 5 6.3 6.3a2.4 2.4 0 0 1 0 3.4L17 19"/>',
  tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
  check: '<path d="m5 12 5 5L20 6"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V4m0 0 4 4m-4-4L8 8"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  external: '<path d="M14 3h7v7m0-7L10 14"/><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6"/>',
  reveal: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 10h18l-2.1 8.4A2 2 0 0 1 17 20H7a2 2 0 0 1-1.9-1.6L3 10Z"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  merge: '<path d="M7 4v5a4 4 0 0 0 4 4h9"/><path d="m17 10 4 3-4 3"/><path d="M7 20v-5a4 4 0 0 1 4-4"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5M12 8h.01"/>',
  alert: '<path d="m10.3 3.7-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.3l-8-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 5-5.5"/>',
  arrowLeft: '<path d="M19 12H5m0 0 6-6m-6 6 6 6"/>',
  arrowRight: '<path d="M5 12h14m0 0-6-6m6 6-6 6"/>',
  sparkles: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/>',
  skip: '<path d="m5 4 10 8-10 8Z"/><path d="M19 5v14"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.34.4.63.73.82.3.17.65.26 1 .26H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"/>',
  refresh: '<path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r=".9" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r=".9" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r=".9" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  eye: '<path d="M2.1 12S5.7 5 12 5s9.9 7 9.9 7-3.6 7-9.9 7-9.9-7-9.9-7Z"/><circle cx="12" cy="12" r="3"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.4-3.4M11 8v6M8 11h6"/>',
  play: '<path d="m7 4 12 8-12 8Z"/>',
  imageOff: '<path d="m2 2 20 20"/><path d="M9 3h10a2 2 0 0 1 2 2v10M3 9v10a2 2 0 0 0 2 2h12"/><path d="m21 15-4.5-4.5"/><path d="M3.5 20.5 9 15"/>',
  arrowUp: '<path d="M12 19V5m0 0-6 6m6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14m0 0 6-6m-6 6-6-6"/>',
};

export const KINDS = {
  image: { label: 'Image', plural: 'Images', icon: 'image' },
  audio: { label: 'Audio', plural: 'Audio', icon: 'audio' },
  video: { label: 'Video', plural: 'Video', icon: 'video' },
  pdf: { label: 'PDF', plural: 'PDFs', icon: 'pdf' },
  document: { label: 'Document', plural: 'Documents', icon: 'document' },
  other: { label: 'File', plural: 'Other files', icon: 'file' },
};

export function icon(name, cls = '') {
  const body = ICONS[name] || ICONS.file;
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function kindMeta(kind) {
  return KINDS[kind] || KINDS.other;
}

export function compareTagsByRecent(a, b) {
  return (b.lastUsedAt || 0) - (a.lastUsedAt || 0)
    || (b.count || 0) - (a.count || 0)
    || a.name.localeCompare(b.name);
}

export function sortTagsByRecent(tags, query = '') {
  const q = String(query || '').trim().toLowerCase();
  return [...tags].sort((a, b) => {
    if (q) {
      const aStarts = a.name.toLowerCase().startsWith(q);
      const bStarts = b.name.toLowerCase().startsWith(q);
      if (aStarts !== bStarts) return aStarts ? -1 : 1;
    }
    return compareTagsByRecent(a, b);
  });
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function plural(n, singular, pluralForm = `${singular}s`) {
  return Number(n) === 1 ? singular : pluralForm;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 1;
  return `${value.toFixed(digits)} ${units[i]}`;
}

const DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const SHORT_DATE_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export function formatDate(ms, { short = false, time = false } = {}) {
  if (!ms) return '—';
  try {
    if (time) return TIME_FMT.format(new Date(ms));
    return (short ? SHORT_DATE_FMT : DATE_FMT).format(new Date(ms));
  } catch {
    return '—';
  }
}

export function formatRelative(ms) {
  if (!ms) return '—';
  const diff = Date.now() - ms;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} hr ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} d ago`;
  return formatDate(ms, { short: true });
}

export function debounce(fn, ms = 250) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  return wrapped;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* -------------------------------------------------------------------------- */
/* Toasts                                                                      */
/* -------------------------------------------------------------------------- */

const TOAST_ICON = { info: 'info', success: 'checkCircle', error: 'alert', warn: 'alert', progress: 'refresh' };

export function toast(message, opts = {}) {
  const root = document.getElementById('toastRoot');
  if (!root) return { update() {}, close() {} };
  let type = opts.type || 'info';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `
    <span class="toast-icon"></span>
    <div class="toast-text"></div>
    <button class="toast-close" type="button" aria-label="Dismiss">${icon('close')}</button>`;
  const iconEl = el.querySelector('.toast-icon');
  const textEl = el.querySelector('.toast-text');
  const closeBtn = el.querySelector('.toast-close');
  textEl.textContent = message;

  function paintIcon() {
    iconEl.innerHTML = type === 'progress' ? '<span class="spinner"></span>' : icon(TOAST_ICON[type] || 'info');
  }
  paintIcon();
  root.appendChild(el);

  let timer = null;
  function armTimeout() {
    if (timer) clearTimeout(timer);
    const timeout = opts.timeout === 0 ? 0 : (opts.timeout ?? (type === 'error' ? 6500 : 4200));
    if (timeout) timer = setTimeout(close, timeout);
  }
  function close() {
    if (timer) clearTimeout(timer);
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  }
  closeBtn.addEventListener('click', close);
  armTimeout();

  return {
    el,
    update(nextMessage, nextType) {
      textEl.textContent = nextMessage;
      if (nextType && nextType !== type) {
        el.classList.remove(type);
        type = nextType;
        el.classList.add(type);
        paintIcon();
        armTimeout();
      }
    },
    close,
  };
}

/* -------------------------------------------------------------------------- */
/* Confirm dialog                                                              */
/* -------------------------------------------------------------------------- */

export function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop confirm-backdrop';
    backdrop.innerHTML = `
      <div class="modal narrow" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div class="modal-head">
          <div><h2 id="confirm-title"></h2></div>
          <button class="icon-btn" type="button" data-confirm="cancel" aria-label="Close">${icon('close')}</button>
        </div>
        <div class="confirm-body"><p class="confirm-message"></p></div>
        <div class="modal-foot">
          <button class="btn" type="button" data-confirm="cancel"></button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="button" data-confirm="ok"></button>
        </div>
      </div>`;
    backdrop.querySelector('h2').textContent = title;
    backdrop.querySelector('.confirm-message').innerHTML = message;
    const [cancelBtn] = backdrop.querySelectorAll('[data-confirm="cancel"]');
    const footCancel = backdrop.querySelector('.modal-foot [data-confirm="cancel"]');
    const okBtn = backdrop.querySelector('[data-confirm="ok"]');
    footCancel.textContent = cancelLabel;
    okBtn.textContent = confirmLabel;
    cancelBtn.textContent = '';
    cancelBtn.innerHTML = icon('close');

    function finish(value) {
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      if (previousFocus && previousFocus.focus) previousFocus.focus();
      resolve(value);
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    }
    backdrop.addEventListener('click', (e) => {
      const action = e.target.closest('[data-confirm]');
      if (action) finish(action.dataset.confirm === 'ok');
      else if (e.target === backdrop) finish(false);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    setTimeout(() => okBtn.focus(), 30);
  });
}

/* -------------------------------------------------------------------------- */
/* Tag editor                                                                  */
/* -------------------------------------------------------------------------- */

export function createTagEditor(options = {}) {
  const {
    getTags = () => [],
    selectedIds = [],
    placeholder = 'Add a tag…',
    allowCreate = true,
    onCreate = null,
    onAdd = null,
    onRemove = null,
    onChange = null,
    maxSuggestions = 30,
  } = options;

  const selected = new Set(selectedIds);
  const localTags = new Map();
  let query = '';
  let isOpen = false;
  let highlight = -1;
  let choices = [];

  const wrap = document.createElement('div');
  wrap.className = 'tag-editor-wrap';
  const editor = document.createElement('div');
  editor.className = 'tag-editor';
  editor.tabIndex = -1;
  const input = document.createElement('input');
  input.className = 'tag-input';
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', 'Tag name');
  const panel = document.createElement('div');
  panel.className = 'tag-suggestions';
  panel.hidden = true;
  editor.appendChild(input);
  wrap.append(editor, panel);

  const findTag = (id) => getTags().find((t) => t.id === id) || localTags.get(id) || null;

  function renderChips() {
    for (const el of editor.querySelectorAll('.tag-chip')) el.remove();
    for (const id of selected) {
      const tag = findTag(id);
      if (!tag) continue;
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.style.setProperty('--tag', tag.color);
      chip.innerHTML = '<span class="tag-dot"></span><span class="chip-name"></span><button class="chip-x" type="button" aria-label="Remove tag">' + icon('close') + '</button>';
      chip.querySelector('.chip-name').textContent = tag.name;
      chip.querySelector('.chip-x').addEventListener('click', (e) => {
        e.stopPropagation();
        removeTag(id);
      });
      editor.insertBefore(chip, input);
    }
  }

  function buildChoices() {
    const all = getTags();
    const q = query.trim().toLowerCase();
    let matches = all.filter((t) => !selected.has(t.id));
    if (q) matches = matches.filter((t) => t.name.toLowerCase().includes(q));
    matches = sortTagsByRecent(matches, q).slice(0, maxSuggestions);
    const exact = q ? all.find((t) => t.name.trim().toLowerCase() === q) : null;
    choices = matches.map((tag) => ({ type: 'tag', tag }));
    if (allowCreate && q && !exact) choices.push({ type: 'create', name: query.trim() });
  }

  function renderPanel() {
    if (!isOpen) {
      panel.hidden = true;
      return;
    }
    buildChoices();
    panel.innerHTML = '';
    if (!choices.length) {
      const empty = document.createElement('div');
      empty.className = 'tag-suggestion';
      empty.style.color = 'var(--ink-3)';
      empty.style.pointerEvents = 'none';
      empty.textContent = allowCreate ? 'Type a name to create a tag' : 'No matching tags';
      panel.appendChild(empty);
    } else {
      choices.forEach((choice, index) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tag-suggestion${index === highlight ? ' active' : ''}${choice.type === 'create' ? ' create' : ''}`;
        if (choice.type === 'tag') {
          btn.innerHTML = `<span class="suggestion-tag-dot" style="--tag:${choice.tag.color}"></span><span class="suggestion-name"></span><span class="suggestion-count"></span>`;
          btn.style.setProperty('--tag', choice.tag.color);
          btn.querySelector('.suggestion-name').textContent = choice.tag.name;
          btn.querySelector('.suggestion-count').textContent = choice.tag.count ? String(choice.tag.count) : '';
        } else {
          btn.innerHTML = `<span class="create-icon">${icon('plus')}</span><span class="suggestion-name"></span>`;
          btn.querySelector('.suggestion-name').textContent = `Create “${choice.name}”`;
        }
        btn.addEventListener('pointerdown', (e) => e.preventDefault());
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          choose(index);
        });
        panel.appendChild(btn);
      });
    }
    panel.hidden = false;
    const active = panel.querySelector('.tag-suggestion.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function openPanel() {
    isOpen = true;
    highlight = query.trim() ? 0 : -1;
    renderPanel();
  }

  function closePanel() {
    isOpen = false;
    panel.hidden = true;
    highlight = -1;
  }

  function notify() {
    if (onChange) onChange([...selected]);
  }

  function addTag(id, { silent = false } = {}) {
    if (selected.has(id)) return;
    const tag = findTag(id);
    if (!tag) return;
    selected.add(id);
    query = '';
    input.value = '';
    renderChips();
    notify();
    if (!silent && onAdd) onAdd(tag);
    if (isOpen) {
      highlight = -1;
      renderPanel();
    }
  }

  function removeTag(id, { silent = false } = {}) {
    if (!selected.has(id)) return;
    const tag = findTag(id);
    selected.delete(id);
    renderChips();
    notify();
    if (!silent && tag && onRemove) onRemove(tag);
    if (isOpen) renderPanel();
  }

  async function choose(index) {
    const choice = choices[index];
    if (!choice) return;
    if (choice.type === 'tag') {
      addTag(choice.tag.id);
      input.focus();
      return;
    }
    const name = choice.name;
    if (!name) return;
    if (!onCreate) return;
    input.disabled = true;
    try {
      const tag = await onCreate(name);
      if (tag) {
        localTags.set(tag.id, { ...tag, count: tag.count || 0 });
        addTag(tag.id);
      }
      query = '';
      input.value = '';
      highlight = -1;
      input.focus();
      renderPanel();
    } catch {
      // The caller surfaces the error; leave the typed text in place.
    } finally {
      input.disabled = false;
      input.focus();
    }
  }

  input.addEventListener('input', () => {
    query = input.value;
    if (!isOpen) {
      isOpen = true;
      highlight = query.trim() ? 0 : -1;
    } else {
      highlight = query.trim() ? 0 : -1;
    }
    renderPanel();
  });
  input.addEventListener('focus', openPanel);
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (!wrap.contains(document.activeElement)) closePanel();
    }, 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) openPanel();
      if (choices.length) {
        highlight = highlight < choices.length - 1 ? highlight + 1 : 0;
        renderPanel();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) openPanel();
      if (choices.length) {
        highlight = highlight > 0 ? highlight - 1 : choices.length - 1;
        renderPanel();
      }
    } else if (e.key === 'Enter' || e.key === ',') {
      if (isOpen && highlight >= 0) {
        e.preventDefault();
        choose(highlight);
      } else if (query.trim()) {
        e.preventDefault();
        if (choices.length) choose(0);
      }
    } else if (e.key === 'Escape') {
      if (isOpen) {
        e.stopPropagation();
        closePanel();
      } else {
        input.blur();
      }
    } else if (e.key === 'Backspace' && !query && selected.size) {
      const last = [...selected].pop();
      removeTag(last);
    }
  });

  editor.addEventListener('click', (e) => {
    if (!e.target.closest('.chip-x')) input.focus();
  });

  const onDocPointer = (e) => {
    if (!wrap.contains(e.target)) closePanel();
  };
  document.addEventListener('pointerdown', onDocPointer);

  renderChips();

  return {
    el: wrap,
    input,
    focus() { input.focus(); },
    getSelected() { return [...selected]; },
    setSelected(ids, { silent = true } = {}) {
      selected.clear();
      for (const id of ids || []) if (findTag(id)) selected.add(id);
      renderChips();
      if (!silent) notify();
      if (isOpen) renderPanel();
    },
    addById(id) { addTag(id); },
    removeById(id) { removeTag(id); },
    refresh() {
      renderChips();
      if (isOpen) renderPanel();
    },
    closePanel,
    destroy() {
      document.removeEventListener('pointerdown', onDocPointer);
      wrap.remove();
    },
  };
}
