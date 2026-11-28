const $ = (sel) => document.querySelector(sel);

const els = {
  loading: $('#authLoading'),
  panel: $('#authPanel'),
  title: $('#authTitle'),
  subtitle: $('#authSubtitle'),
  loginForm: $('#loginForm'),
  loginName: $('#loginName'),
  loginPassword: $('#loginPassword'),
  loginSubmit: $('#loginSubmit'),
  setupForm: $('#setupForm'),
  setupName: $('#setupName'),
  setupPassword: $('#setupPassword'),
  setupConfirm: $('#setupConfirm'),
  setupToken: $('#setupToken'),
  setupTokenField: $('#setupTokenField'),
  setupSubmit: $('#setupSubmit'),
  setupLocked: $('#setupLocked'),
  error: $('#authError'),
};

let mode = 'login';

function showError(message) {
  els.error.textContent = message;
  els.error.hidden = !message;
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = label || 'Please wait…';
  } else if (button.dataset.label) {
    button.textContent = button.dataset.label;
  }
}

async function readJson(res) {
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) return res.json().catch(() => ({}));
  return {};
}

async function boot() {
  try {
    const res = await fetch('/api/auth/state', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    const state = await readJson(res);
    if (state.user) {
      window.location.replace('/');
      return;
    }
    els.loading.hidden = true;
    els.panel.hidden = false;

    if (state.needsSetup) {
      mode = 'setup';
      els.title.textContent = 'Create your admin profile';
      els.subtitle.textContent = 'This private library has no members yet. Set up the first administrator.';
      els.loginForm.hidden = true;
      els.setupForm.hidden = false;
      els.setupTokenField.hidden = !state.setupRequiresToken || state.setupLocked;
      els.setupLocked.hidden = !state.setupLocked;
      els.setupSubmit.disabled = Boolean(state.setupLocked);
      if (state.setupLocked) showError('');
      if (state.setupRequiresToken && !state.setupLocked) {
        els.setupToken.required = true;
      }
      setTimeout(() => els.setupName.focus(), 40);
    } else {
      mode = 'login';
      els.title.textContent = 'Sign in';
      els.subtitle.textContent = 'Enter your member profile to open the library.';
      els.loginForm.hidden = false;
      els.setupForm.hidden = true;
      setTimeout(() => els.loginName.focus(), 40);
    }
  } catch {
    els.loading.hidden = true;
    els.panel.hidden = false;
    els.loginForm.hidden = true;
    els.setupForm.hidden = true;
    els.title.textContent = 'Server unavailable';
    els.subtitle.textContent = 'The gallery server could not be reached.';
    showError('Check that the server is running, then reload this page.');
  }
}

els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');
  setBusy(els.loginSubmit, true, 'Signing in…');
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        name: els.loginName.value,
        password: els.loginPassword.value,
      }),
    });
    const data = await readJson(res);
    if (!res.ok) throw new Error(data.error || 'Could not sign in.');
    window.location.replace('/');
  } catch (err) {
    showError(err.message || 'Could not sign in.');
    setBusy(els.loginSubmit, false);
  }
});

els.setupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError('');
  if (els.setupPassword.value !== els.setupConfirm.value) {
    showError('Passwords do not match.');
    els.setupConfirm.focus();
    return;
  }
  if (els.setupPassword.value.length < 8) {
    showError('Password must be at least 8 characters.');
    els.setupPassword.focus();
    return;
  }
  setBusy(els.setupSubmit, true, 'Creating profile…');
  try {
    const res = await fetch('/api/auth/setup', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        name: els.setupName.value,
        password: els.setupPassword.value,
        setupToken: els.setupTokenField.hidden ? '' : els.setupToken.value,
      }),
    });
    const data = await readJson(res);
    if (!res.ok) throw new Error(data.error || 'Could not create the admin profile.');
    window.location.replace('/');
  } catch (err) {
    showError(err.message || 'Could not create the admin profile.');
    setBusy(els.setupSubmit, false);
  }
});

for (const toggle of document.querySelectorAll('[data-toggle-password]')) {
  toggle.addEventListener('click', () => {
    const input = document.getElementById(toggle.dataset.togglePassword);
    if (!input) return;
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggle.textContent = showing ? 'Show' : 'Hide';
    toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    input.focus();
  });
}

boot();
