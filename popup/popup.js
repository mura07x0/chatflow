// popup/popup.js — ChatFlow v1.4
// Uses chrome.tabs.sendMessage to talk to content script.
// Works on Chrome, Edge, Opera, Firefox, Safari (WebExtensions).

// ── Cross-browser shim ────────────────────────────────────────────────────────
const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;

const SUPPORTED    = ['chatgpt.com','chat.openai.com','claude.ai','gemini.google.com','grok.com','x.com'];
const PURCHASE_URL = 'https://ezlife.lemonsqueezy.com/checkout/buy/2a6ad10a-c969-43c3-b8e5-f68667461b50';
const DAILY_LIMIT  = 10;
const TRIAL_DAYS   = 3;

// ── Tab helpers ───────────────────────────────────────────────────────────────
async function getActiveTab() {
  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    return (tabs && tabs[0]) ? tabs[0] : null;
  } catch { return null; }
}

function isAIUrl(url) {
  return url && SUPPORTED.some(d => url.includes(d));
}

// ── Send message to content script ───────────────────────────────────────────
// Returns response or null on failure.
// This works on all browsers including Safari — no scripting.executeScript needed.
async function sendToPage(type, extra) {
  try {
    const tab = await getActiveTab();
    if (!tab || !isAIUrl(tab.url)) return null;

    return await new Promise((resolve) => {
      const msg = Object.assign({ type }, extra || {});
      try {
        ext.tabs.sendMessage(tab.id, msg, (response) => {
          // Chrome sets lastError if content script isn't loaded yet
          if (ext.runtime.lastError) { resolve(null); return; }
          resolve(response || null);
        });
      } catch { resolve(null); }
    });
  } catch { return null; }
}

// ── Storage helpers ───────────────────────────────────────────────────────────
function storageGet(keys) {
  return new Promise(r => {
    try { ext.storage.local.get(keys, data => r(data || {})); }
    catch { r({}); }
  });
}
function storageSet(obj) {
  return new Promise(r => {
    try { ext.storage.local.set(obj, () => r()); }
    catch { r(); }
  });
}
function syncGet(keys) {
  return new Promise(r => {
    try { ext.storage.sync.get(keys, data => r(data || {})); }
    catch { r({}); }
  });
}
function syncSet(obj) {
  return new Promise(r => {
    try { ext.storage.sync.set(obj, () => r()); }
    catch { r(); }
  });
}

function fmt(n) { return (n==null||isNaN(n)) ? '—' : n>=1000 ? (n/1000).toFixed(1)+'k' : String(n); }
function esc(s) { return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function today() { return new Date().toISOString().slice(0,10); }

// Safe DOM builder — avoids innerHTML for dynamic content
function el(tag, attrs, children) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v;
    else if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v);
  }
  if (children) for (const c of (Array.isArray(children) ? children : [children])) {
    if (typeof c === 'string') e.appendChild(document.createTextNode(c));
    else if (c) e.appendChild(c);
  }
  return e;
}
function emptyState(icon, title, desc) {
  return el('div', {class:'empty'}, [
    el('div', {class:'empty-icon', text: icon}),
    el('div', {class:'empty-title', text: title}),
    desc ? el('div', {class:'empty-desc', text: desc}) : null
  ].filter(Boolean));
}

// ── License ───────────────────────────────────────────────────────────────────
const LK = {
  INSTALL: 'chatflow_install_date',
  KEY:     'chatflow_license_key',
  STATUS:  'chatflow_license_status',
  USAGE:   'chatflow_daily_usage',
};

async function getLicenseState() {
  const data       = await storageGet(Object.values(LK));
  const installed  = data[LK.INSTALL] || Date.now();
  const status     = data[LK.STATUS];
  const usage      = data[LK.USAGE] || { date:'', count:0 };
  const usageToday = usage.date === today() ? (usage.count||0) : 0;
  const daysSince  = (Date.now() - installed) / (1000*60*60*24);
  const daysLeft   = Math.max(0, Math.ceil(TRIAL_DAYS - daysSince));
  const hoursLeft  = Math.max(0, TRIAL_DAYS*24 - daysSince*24);

  let tier = 'free';
  if (status === 'pro') tier = 'pro';
  else if (daysSince < TRIAL_DAYS) tier = 'trial';

  return { tier, daysSince, daysLeft, hoursLeft,
    trialPct: Math.max(5, Math.min(100, (daysLeft/TRIAL_DAYS)*100)),
    usageToday, remaining: Math.max(0, DAILY_LIMIT - usageToday) };
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  // Record install date — check sync first to prevent trial reset via reinstall
  const d = await storageGet([LK.INSTALL]);
  const s = await syncGet([LK.INSTALL]);
  if (s[LK.INSTALL]) {
    // Trial already started (survives reinstall) — restore to local
    if (!d[LK.INSTALL] || d[LK.INSTALL] > s[LK.INSTALL]) {
      await storageSet({ [LK.INSTALL]: s[LK.INSTALL] });
    }
  } else if (d[LK.INSTALL]) {
    // Local exists but sync doesn't — push to sync
    await syncSet({ [LK.INSTALL]: d[LK.INSTALL] });
  } else {
    // Brand new install
    const now = Date.now();
    await storageSet({ [LK.INSTALL]: now });
    await syncSet({ [LK.INSTALL]: now });
  }

  const tab  = await getActiveTab();
  const isAI = isAIUrl(tab?.url);

  const noTabEl = document.getElementById('no-tab-screen');
  const mainEl  = document.getElementById('main-content');

  if (!isAI) {
    noTabEl.style.display = 'block';
    mainEl.style.display  = 'none';
    return;
  }

  noTabEl.style.display = 'none';
  mainEl.style.display  = 'block';

  await renderTierBanner();
  await initStats();

  // Re-validate license in background (every 24h)
  revalidateLicense();
}

async function revalidateLicense() {
  const data = await storageGet([LK.STATUS, LK.KEY, 'chatflow_instance_id', 'chatflow_last_validated']);
  if (data[LK.STATUS] !== 'pro' || !data[LK.KEY]) return;

  const lastCheck = data['chatflow_last_validated'] || 0;
  const hoursSince = (Date.now() - lastCheck) / (1000 * 60 * 60);
  if (hoursSince < 24) return; // checked recently

  try {
    const body = { license_key: data[LK.KEY] };
    if (data['chatflow_instance_id']) body.instance_id = data['chatflow_instance_id'];
    const resp = await fetch('https://api.lemonsqueezy.com/v1/licenses/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await resp.json();

    if (result.valid) {
      await storageSet({ chatflow_last_validated: Date.now() });
    } else {
      // License revoked/expired/disabled — remove Pro
      await storageSet({ [LK.STATUS]: '', [LK.KEY]: '', chatflow_instance_id: '', chatflow_last_validated: 0 });
      await renderTierBanner();
      await initStats();
    }
  } catch {
    // Network error — allow 7-day grace period
    const daysSince = (Date.now() - lastCheck) / (1000 * 60 * 60 * 24);
    if (daysSince > 7) {
      await storageSet({ [LK.STATUS]: '', [LK.KEY]: '', chatflow_instance_id: '', chatflow_last_validated: 0 });
      await renderTierBanner();
      await initStats();
    }
  }
}

// ── Open AI links ─────────────────────────────────────────────────────────────
document.querySelectorAll('.open-link').forEach(el => {
  el.addEventListener('click', e => {
    e.preventDefault();
    const url = el.getAttribute('href');
    if (url) ext.tabs.create({ url });
  });
});

// ── Tabs ──────────────────────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
    if (tab.dataset.tab === 'prompts') initPrompts();
    if (tab.dataset.tab === 'search')  initSearch();
    if (tab.dataset.tab === 'pins')    initPins();
    if (tab.dataset.tab === 'export')  initExport();
  });
});

// ── Tier banner ───────────────────────────────────────────────────────────────
async function renderTierBanner() {
  const ls = await getLicenseState();

  document.getElementById('state-trial').style.display = ls.tier==='trial' ? '' : 'none';
  document.getElementById('state-pro').style.display   = ls.tier==='pro'   ? '' : 'none';
  document.getElementById('state-free').style.display  = ls.tier==='free'  ? '' : 'none';

  const banner = document.getElementById('tier-banner');
  banner.className = 'tier-banner ' + ls.tier;

  if (ls.tier === 'trial') {
    setTimeout(() => {
      const bar = document.getElementById('trial-bar');
      if (bar) bar.style.width = ls.trialPct + '%';
    }, 80);
    const leftEl  = document.getElementById('trial-left');
    const rightEl = banner.querySelector('.prog-r');
    if (leftEl) leftEl.textContent = ls.daysLeft >= 1
      ? ls.daysLeft + ' day' + (ls.daysLeft !== 1 ? 's' : '') + ' left'
      : Math.ceil(ls.hoursLeft) + 'h left';
    if (rightEl) rightEl.textContent = 'Day ' + Math.ceil(ls.daysSince) + ' / ' + TRIAL_DAYS;
  }

  if (ls.tier === 'free') {
    const dots = document.getElementById('usage-dots');
    if (dots) {
      dots.replaceChildren();
      for (let i = 0; i < DAILY_LIMIT; i++) {
        const d = document.createElement('div');
        d.className = 'usage-dot' + (i < ls.usageToday ? ' used' : '');
        if (i < ls.usageToday) {
          d.style.cssText = 'opacity:0;transform:scale(0.4)';
          setTimeout(() => {
            d.style.transition = 'opacity 0.2s,transform 0.2s';
            d.style.opacity = '1'; d.style.transform = '';
          }, 60 + i * 30);
        }
        dots.appendChild(d);
      }
    }
    const remEl = document.getElementById('free-remaining');
    if (remEl) remEl.textContent = ls.remaining;
  }
}

// ── Stats ─────────────────────────────────────────────────────────────────────
async function initStats() {
  const ls = await getLicenseState();

  // Use message passing — works on all browsers including Safari
  const resp = await sendToPage('CHATFLOW_GET_STATS');

  const dot    = document.getElementById('conn-dot');
  const notice = document.getElementById('no-chat');
  const cont   = document.getElementById('stats-content');
  const chip   = document.getElementById('platform-chip');

  if (!resp || !resp.ok) {
    if (dot)    dot.classList.add('off');
    if (notice) {
      notice.style.display = '';
      notice.textContent = resp?.reason === 'store_not_ready'
        ? 'ChatFlow is loading… Please wait a moment.'
        : 'Could not connect. Try refreshing the AI tab.';
    }
    if (cont) cont.style.display = 'none';
    return;
  }

  const data = resp.data;
  if (dot)    dot.classList.remove('off');
  if (notice) notice.style.display = 'none';
  if (cont)   cont.style.display = '';

  if (chip && data.platform) {
    chip.textContent       = data.platform.name;
    chip.style.color       = data.platform.color;
    chip.style.borderColor = data.platform.color + '55';
    chip.style.background  = data.platform.color + '18';
    chip.style.display     = '';
    if (dot) dot.style.background = data.platform.color;
  }

  const live = data.total - data.evicted;
  const coll = data.collapsed;
  const set  = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };

  set('s-total',     data.total);
  set('s-evicted',   data.evicted);
  set('s-sub',       live + ' in memory');
  set('s-rendered',  Math.max(0, live - coll));
  set('s-collapsed', coll);
  set('s-vs',        data.vsEnabled ? '✓ on' : '✗ off');

  // Token counter — gated by tier
  const tierFromPage  = data.tier || ls.tier;
  const showTokens    = tierFromPage === 'pro' || tierFromPage === 'trial';
  const tokenRow      = document.getElementById('token-counter-row');
  const tokenLock     = document.getElementById('token-lock-row');
  if (tokenRow)  tokenRow.style.display  = showTokens ? '' : 'none';
  if (tokenLock) tokenLock.style.display = showTokens ? 'none' : '';

  if (showTokens) {
    set('s-tokens', fmt(data.totalTokens));
    const pct = Math.min(100, (data.totalTokens / 128000) * 100);
    const bar = document.getElementById('s-bar');
    if (bar) {
      bar.style.width = pct + '%';
      bar.className = 'bar-fill' + (pct > 80 ? ' danger' : pct > 60 ? ' warn' : '');
    }
  }
}

// ── Prompts ───────────────────────────────────────────────────────────────────
const PKEY = 'chatflow_prompts_v2';
const DEFAULTS = [
  {id:'d1',title:'Fix this code',  body:'Fix this code and explain what was wrong:\n\n```\n{{code}}\n```', tag:'dev',     slash:'/fix'},
  {id:'d2',title:'Explain simply', body:'Explain this simply for a beginner:\n\n{{text}}',                 tag:'learning', slash:'/explain'},
  {id:'d3',title:'Refactor',       body:'Refactor for readability and performance:\n\n```{{language}}\n{{code}}\n```', tag:'dev', slash:'/refactor'},
  {id:'d4',title:'Summarize',      body:'Summarize in {{length}} bullet points:\n\n{{text}}',               tag:'writing',  slash:'/summarize'},
  {id:'d5',title:'Write tests',    body:'Write unit tests using {{framework}}:\n\n```\n{{code}}\n```',      tag:'dev',      slash:'/tests'},
  {id:'d6',title:'Translate',      body:'Translate to {{language}}, preserve tone:\n\n{{text}}',            tag:'writing',  slash:'/translate'},
].map(p => Object.assign({}, p, { createdAt: Date.now(), isDefault: true }));

let allPrompts = [], activeTag = 'all', editingId = null;

async function getPrompts()   { const d = await storageGet([PKEY]); return d[PKEY] || null; }
async function savePrompts(a) { return storageSet({ [PKEY]: a }); }
function getVars(b) { return [...new Set((b.match(/\{\{(\w+)\}\}/g)||[]).map(m => m.slice(2,-2)))]; }

async function initPrompts() {
  const [stored, ls] = await Promise.all([getPrompts(), getLicenseState()]);
  if (!stored || !stored.length) { allPrompts = DEFAULTS.slice(); await savePrompts(allPrompts); }
  else allPrompts = stored;

  const limitBar = document.getElementById('prompt-limit-bar');
  const plbText  = document.getElementById('plb-text');
  if (limitBar) {
    if (ls.tier === 'free') {
      limitBar.style.display = '';
      if (plbText) plbText.textContent = ls.remaining > 0
        ? '⚡ ' + ls.remaining + ' boosted prompts left today'
        : '⚡ Daily limit reached — resets at midnight';
    } else {
      limitBar.style.display = 'none';
    }
  }
  renderPrompts(ls);
}

function renderPrompts(ls) {
  const q    = (document.getElementById('prompt-search').value || '').toLowerCase();
  const list = document.getElementById('prompt-list');

  let items = allPrompts.slice();
  if (activeTag !== 'all') items = items.filter(p => p.tag === activeTag);
  if (q) items = items.filter(p =>
    p.title.toLowerCase().includes(q) ||
    p.body.toLowerCase().includes(q) ||
    (p.slash||'').toLowerCase().includes(q)
  );

  if (!items.length) {
    list.replaceChildren(emptyState('🔍', 'No prompts found'));
    return;
  }

  list.replaceChildren();
  items.forEach(p => {
    const titleEl = el('div', {class:'pi-title'}, [p.title]);
    if (p.slash) titleEl.appendChild(el('span', {class:'pi-slash', text: p.slash}));
    const acts = el('div', {class:'pi-acts'}, [
      el('button', {class:'bico bcopy', 'data-id': p.id, title:'Copy', text:'⎘'}),
      el('button', {class:'bico bedit', 'data-id': p.id, title:'Edit', text:'✎'}),
    ]);
    if (!p.isDefault) acts.appendChild(el('button', {class:'bico bdel', 'data-id': p.id, title:'Delete', text:'✕'}));
    list.appendChild(el('div', {class:'pi', 'data-id': p.id}, [
      el('div', {class:'pi-info'}, [
        titleEl,
        el('div', {class:'pi-preview', text: p.body.slice(0,72) + (p.body.length>72?'…':'')}),
      ]),
      el('span', {class:'pi-tag', 'data-tag': p.tag||'other', text: p.tag||'other'}),
      acts
    ]));
  });

  list.querySelectorAll('.bcopy').forEach(b => b.addEventListener('click', async e => {
    e.stopPropagation();
    const p = allPrompts.find(x => x.id === b.dataset.id);
    if (!p) return;
    await navigator.clipboard.writeText(p.body);
    b.textContent = '✓'; setTimeout(() => { b.textContent = '⎘'; }, 1400);
  }));

  list.querySelectorAll('.bedit').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation(); openModal(b.dataset.id);
  }));

  list.querySelectorAll('.bdel').forEach(b => b.addEventListener('click', async e => {
    e.stopPropagation();
    if (!confirm('Delete this prompt?')) return;
    allPrompts = allPrompts.filter(p => p.id !== b.dataset.id);
    await savePrompts(allPrompts); renderPrompts(ls);
  }));

  list.querySelectorAll('.pi').forEach(row => row.addEventListener('click', async () => {
    const p = allPrompts.find(x => x.id === row.dataset.id);
    if (!p) return;

    if (ls.tier === 'free') {
      if (ls.remaining <= 0) { showLicensePanel(); return; }
      const d = await storageGet([LK.USAGE]);
      const u = d[LK.USAGE] || { date:'', count:0 };
      const c = (u.date === today() ? (u.count||0) : 0) + 1;
      await storageSet({ [LK.USAGE]: { date: today(), count: c } });
      ls.remaining--; ls.usageToday++;
    }

    // Use message passing to inject prompt
    const resp = await sendToPage('CHATFLOW_INJECT_PROMPT', { text: p.body });
    if (!resp || !resp.ok) {
      // Fallback: copy to clipboard
      await navigator.clipboard.writeText(p.body).catch(() => {});
    }
    window.close();
  }));
}

document.getElementById('prompt-search').addEventListener('input', () => getLicenseState().then(renderPrompts));
document.getElementById('tag-filter').addEventListener('click', e => {
  const pill = e.target.closest('.tag-pill');
  if (!pill) return;
  document.querySelectorAll('.tag-pill').forEach(p => p.classList.remove('active'));
  pill.classList.add('active');
  activeTag = pill.dataset.tag;
  getLicenseState().then(renderPrompts);
});
document.getElementById('btn-new-prompt').addEventListener('click', () => openModal(null));
document.getElementById('plb-upgrade-btn')?.addEventListener('click', showLicensePanel);

// ── Modal ─────────────────────────────────────────────────────────────────────
function openModal(id) {
  editingId = id;
  document.getElementById('moverlay').classList.remove('hidden');
  document.getElementById('modal-title').textContent = id ? 'Edit Prompt' : 'New Prompt';
  const p = id ? allPrompts.find(x => x.id === id) : null;
  document.getElementById('f-title').value = p?.title || '';
  document.getElementById('f-slash').value = p?.slash || '';
  document.getElementById('f-tag').value   = p?.tag   || 'dev';
  document.getElementById('f-body').value  = p?.body  || '';
  showVarHint(p?.body || '');
  document.getElementById('f-title').focus();
}
function closeModal() { document.getElementById('moverlay').classList.add('hidden'); editingId = null; }
function showVarHint(t) {
  const v = getVars(t);
  document.getElementById('f-var-hint').textContent = v.length ? 'Variables: ' + v.map(x => '{{'+x+'}}').join('  ') : '';
}
document.getElementById('f-body').addEventListener('input', e => showVarHint(e.target.value));
document.getElementById('modal-cancel').addEventListener('click', closeModal);
document.getElementById('moverlay').addEventListener('click', e => { if (e.target===e.currentTarget) closeModal(); });
document.getElementById('modal-save').addEventListener('click', async () => {
  const title = document.getElementById('f-title').value.trim();
  const slash  = document.getElementById('f-slash').value.trim();
  const tag    = document.getElementById('f-tag').value;
  const body   = document.getElementById('f-body').value.trim();
  if (!title || !body) return;
  if (editingId) {
    const i = allPrompts.findIndex(p => p.id === editingId);
    if (i > -1) allPrompts[i] = Object.assign({}, allPrompts[i], { title, slash, tag, body, updatedAt: Date.now() });
  } else {
    allPrompts.push({ id:'p'+Date.now(), title, slash, tag, body, createdAt: Date.now(), isDefault: false });
  }
  await savePrompts(allPrompts);
  closeModal(); getLicenseState().then(renderPrompts);
});

// ── Export ────────────────────────────────────────────────────────────────────
async function initExport() {
  const [ls, resp] = await Promise.all([
    getLicenseState(),
    sendToPage('CHATFLOW_GET_EXPORT_INFO')
  ]);

  if (resp && resp.ok) {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('e-total',    resp.data.total);
    set('e-evicted',  resp.data.evicted + ' stored');
    set('e-platform', resp.data.platform);
  }

  const locked  = ls.tier === 'free';
  const lockMsg = document.getElementById('export-locked-msg');
  const options = document.querySelectorAll('.eoption');

  if (locked) {
    if (lockMsg) lockMsg.style.display = '';
    options.forEach(o => {
      o.classList.remove('clickable'); o.classList.add('locked');
      if (!o.querySelector('.lock-badge')) {
        const b = document.createElement('span'); b.className = 'lock-badge'; b.textContent = 'PRO'; o.appendChild(b);
      }
    });
  } else {
    if (lockMsg) lockMsg.style.display = 'none';
    options.forEach(o => {
      o.classList.add('clickable'); o.classList.remove('locked');
      o.querySelector('.lock-badge')?.remove();
    });
  }
}

async function triggerExport(format) {
  const ls = await getLicenseState();
  if (ls.tier === 'free') { showLicensePanel(); return; }

  const tab = await getActiveTab();
  if (!tab || !isAIUrl(tab.url)) { alert('Please open ChatGPT, Claude, Gemini or Grok first.'); return; }

  const options  = document.querySelectorAll('.eoption');
  const progress = document.getElementById('export-progress');
  const label    = document.getElementById('eprogress-label');
  const msgs     = { docx:'Building Word document…', txt:'Writing text file…', markdown:'Generating Markdown…', csv:'Building CSV…', xlsx:'Building Excel spreadsheet…' };

  options.forEach(o => o.style.display = 'none');
  if (progress) progress.style.display = 'block';
  if (label)    label.textContent = msgs[format] || 'Preparing…';

  try {
    // Send export message to content script
    const resp = await sendToPage('CHATFLOW_EXPORT', { format });
    if (!resp || !resp.ok) {
      throw new Error(resp?.reason || 'Export failed');
    }
    await new Promise(r => setTimeout(r, 800));
  } catch(e) {
    alert('Export error: ' + e.message + '\n\nMake sure the AI chat tab is open and has messages.');
  } finally {
    options.forEach(o => o.style.display = '');
    if (progress) progress.style.display = 'none';
  }
  window.close();
}

document.getElementById('btn-export-docx').addEventListener('click', () => triggerExport('docx'));
document.getElementById('btn-export-txt').addEventListener('click',  () => triggerExport('txt'));
document.getElementById('btn-export-md').addEventListener('click',   () => triggerExport('markdown'));
document.getElementById('btn-export-csv').addEventListener('click',  () => triggerExport('csv'));
document.getElementById('btn-export-xlsx').addEventListener('click', () => triggerExport('xlsx'));
document.getElementById('export-upgrade-btn')?.addEventListener('click', showLicensePanel);

// ── License panel ─────────────────────────────────────────────────────────────
function showLicensePanel() {
  const panel = document.getElementById('license-panel');
  if (panel) panel.classList.remove('hidden');
  const keyEl = document.getElementById('lb-key');
  if (keyEl) { keyEl.value = ''; keyEl.focus(); }
  const errEl = document.getElementById('lb-error');
  if (errEl) errEl.textContent = '';
}
function hideLicensePanel() {
  const panel = document.getElementById('license-panel');
  if (panel) panel.classList.add('hidden');
}

document.getElementById('lb-cancel').addEventListener('click', hideLicensePanel);
document.getElementById('license-panel').addEventListener('click', e => { if (e.target===e.currentTarget) hideLicensePanel(); });

['trial-upgrade-btn','free-upgrade-btn'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', () => ext.tabs.create({ url: PURCHASE_URL }));
});
['trial-license-link','free-license-link'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', showLicensePanel);
});

document.getElementById('lb-activate').addEventListener('click', async () => {
  const keyEl = document.getElementById('lb-key');
  const btn   = document.getElementById('lb-activate');
  const errEl = document.getElementById('lb-error');
  const key   = keyEl?.value.trim() || '';

  if (key.length < 8) { if (errEl) errEl.textContent = 'Please enter a valid key'; return; }

  btn.disabled = true; btn.textContent = 'Validating…';
  if (errEl) errEl.textContent = '';

  try {
    // Call Lemon Squeezy activate API
    const resp = await fetch('https://api.lemonsqueezy.com/v1/licenses/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ license_key: key, instance_name: 'chatflow_' + Date.now() }),
    });
    const data = await resp.json();

    if (data.activated || data.valid) {
      // License is valid — save locally
      const instanceId = data.instance?.id || '';
      await storageSet({
        [LK.KEY]: key,
        [LK.STATUS]: 'pro',
        chatflow_instance_id: instanceId,
        chatflow_last_validated: Date.now(),
      });
      await renderTierBanner();
      await initStats();
      btn.textContent = '✓ Activated!';
      btn.style.background = '#22D3A0';
      setTimeout(() => { hideLicensePanel(); window.close(); }, 1000);
    } else {
      // Activation failed
      const msg = data.error || 'Invalid or already-used licence key.';
      if (errEl) errEl.textContent = msg;
      btn.disabled = false; btn.textContent = 'Activate →';
    }
  } catch (e) {
    if (errEl) errEl.textContent = 'Network error — check your connection and try again.';
    btn.disabled = false; btn.textContent = 'Activate →';
  }
});

// ── Search ───────────────────────────────────────────────────────────────────
function initSearch() {
  const input = document.getElementById('chat-search-input');
  const results = document.getElementById('search-results');
  if (!input || !results) return;

  // Remove old listener by replacing element
  const newInput = input.cloneNode(true);
  input.parentNode.replaceChild(newInput, input);

  let debounce = null;
  newInput.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const q = newInput.value.trim();
      if (!q) {
        results.replaceChildren(emptyState('⌕', 'Search messages', 'Type to find text in the current chat'));
        return;
      }
      const resp = await sendToPage('CHATFLOW_SEARCH', { query: q });
      if (!resp || !resp.ok || !resp.results.length) {
        results.replaceChildren(emptyState('🔍', 'No matches'));
        return;
      }
      results.replaceChildren();
      resp.results.forEach(r => {
        const roleLabel = r.role === 'user' ? 'You' : 'AI';
        // Build snippet with highlighted match using safe DOM
        const snippet = el('span', {class:'sr-snippet'});
        const parts = r.snippet.split(new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'));
        parts.forEach(part => {
          if (part.toLowerCase() === q.toLowerCase()) {
            snippet.appendChild(el('mark', null, [part]));
          } else {
            snippet.appendChild(document.createTextNode(part));
          }
        });
        const item = el('div', {class:'sr-item', 'data-idx': String(r.index)}, [
          el('span', {class:'sr-role ' + r.role, text: roleLabel}),
          snippet
        ]);
        item.addEventListener('click', async () => {
          await sendToPage('CHATFLOW_SCROLL_TO', { index: r.index });
        });
        results.appendChild(item);
      });
    }, 250);
  });

  newInput.focus();
}

// ── Pins ─────────────────────────────────────────────────────────────────────
async function initPins() {
  const resp = await sendToPage('CHATFLOW_GET_PINS');
  const list = document.getElementById('pin-list');
  if (!list) return;

  const pins = (resp && resp.ok) ? resp.pins : [];

  if (!pins.length) {
    list.replaceChildren(emptyState('📌', 'No pinned facts', 'Pin key facts from chat or add your own notes'));
    return;
  }

  list.replaceChildren();
  pins.forEach(p => {
    const date = new Date(p.createdAt).toLocaleDateString();
    const copyBtn = el('button', {class:'pin-btn copy-pin', title:'Copy', text:'⎘'});
    const delBtn = el('button', {class:'pin-btn del del-pin', title:'Remove', text:'✕'});
    const item = el('div', {class:'pin-item', 'data-id': p.id}, [
      el('div', {class:'pin-text', text: p.text}),
      el('div', {class:'pin-meta'}, [
        el('span', {class:'pin-date', text: date}),
        el('div', {class:'pin-actions'}, [copyBtn, delBtn])
      ])
    ]);

    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(p.text);
      copyBtn.textContent = '✓'; setTimeout(() => { copyBtn.textContent = '⎘'; }, 1200);
    });

    delBtn.addEventListener('click', async () => {
      await sendToPage('CHATFLOW_UNPIN', { pinId: p.id });
      item.remove();
      if (!list.querySelector('.pin-item')) {
        list.replaceChildren(emptyState('📌', 'No pinned facts', 'Pin key facts from chat or add your own notes'));
      }
    });

    list.appendChild(item);
  });
}

// Pin add button
document.getElementById('pin-add-btn')?.addEventListener('click', async () => {
  const input = document.getElementById('pin-add-input');
  const text = input?.value.trim();
  if (!text) return;
  await sendToPage('CHATFLOW_PIN', { text });
  input.value = '';
  initPins();
});

document.getElementById('pin-add-input')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('pin-add-btn')?.click();
});

// ── Compact mode toggle ──────────────────────────────────────────────────────
const compactToggle = document.getElementById('compact-toggle');
if (compactToggle) {
  // Load initial state
  sendToPage('CHATFLOW_COMPACT_STATE').then(resp => {
    if (resp && resp.ok) compactToggle.checked = resp.compact;
  });

  compactToggle.addEventListener('change', async () => {
    await sendToPage('CHATFLOW_COMPACT_TOGGLE');
  });
}

// ── Debug / Diagnose ──────────────────────────────────────────────────────────
document.getElementById('btn-debug')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-debug');
  if (btn) { btn.textContent = 'Scanning…'; btn.style.color = '#F5C542'; }

  // First: DOM scan to find what selectors work
  const domResp = await sendToPage('CHATFLOW_DOM_SCAN');
  // Second: store diagnostic
  const diagResp = await sendToPage('CHATFLOW_DIAGNOSE');

  if (btn) { btn.textContent = 'Debug'; btn.style.color = ''; }

  var lines = ['=== ChatFlow Diagnostic ===', ''];

  if (domResp && domResp.ok) {
    lines.push('DOM Selectors found:');
    if (domResp.selectors.length === 0) {
      lines.push('  NONE — ChatGPT may have changed structure!');
    } else {
      domResp.selectors.forEach(function(s) { lines.push('  ' + s); });
    }
    lines.push('');
    lines.push('Role nodes: ' + (domResp.roles.join(', ') || 'none'));
    lines.push(domResp.main || '');
    lines.push('');
  } else {
    lines.push('DOM scan failed — page not connected.');
    lines.push('Try: reload extension + refresh AI tab.');
  }

  if (diagResp && diagResp.ok) {
    var d = diagResp.data;
    lines.push('=== Message Store ===');
    lines.push('Platform: ' + d.platform);
    lines.push('Total: ' + d.total + '  User: ' + d.user + '  Asst: ' + d.assistant + '  Unknown: ' + d.unknown);
    if (d.preview.length > 0) {
      lines.push('');
      lines.push('First messages:');
      d.preview.forEach(function(p) { lines.push('  [' + p.role + '] ' + p.preview); });
    }
  }

  alert(lines.join('\n'));
});

// ── Start ─────────────────────────────────────────────────────────────────────
init();

