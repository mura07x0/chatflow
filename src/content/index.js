(function() {
// src/content/index.js — HUD + message bridge + search + collapse + pins + compact mode

// Global error catcher — logs any crash to console
window.addEventListener('error', function(e) {
  console.error('[ChatFlow CRASH]', e.message, 'at', e.filename, 'line', e.lineno);
});



const log = () => window.__chatflow_logger;

// ── Message bridge ────────────────────────────────────────────────────────────
// Popup sends chrome.tabs.sendMessage → content script replies here.
// Much more reliable than scripting.executeScript across all browsers + Safari.

const _ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;

_ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'CHATFLOW_GET_STATS') {
    try {
      const store   = window.__chatflow_msgstore;
      const vs      = window.__chatflow_vscroll;
      const p       = window.__chatflow_platform;
      const lic     = window.__chatflow_license;

      if (!store) { sendResponse({ ok: false, reason: 'store_not_ready' }); return true; }

      const stats   = store.getStats ? store.getStats() : {};
      const vsStats = (vs && vs.getStats) ? vs.getStats() : {};

      sendResponse({
        ok: true,
        data: {
          total:        stats.total        || 0,
          evicted:      stats.evicted      || 0,
          totalTokens:  stats.totalTokens  || 0,
          vsEnabled:    vsStats.enabled    || false,
          collapsed:    vsStats.collapsedCount || 0,
          platform:     p ? { name: p.name, color: p.color, key: p.key } : null,
          tier:         lic ? lic.getTier() : 'free',
        }
      });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  if (msg.type === 'CHATFLOW_GET_EXPORT_INFO') {
    try {
      const store = window.__chatflow_msgstore;
      const p     = window.__chatflow_platform;
      if (!store) { sendResponse({ ok: false }); return true; }
      sendResponse({
        ok: true,
        data: {
          total:    store.index ? store.index.length : 0,
          evicted:  store.index ? store.index.filter(m => m.evicted).length : 0,
          platform: p ? p.name : '—',
        }
      });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  if (msg.type === 'CHATFLOW_EXPORT') {
    try {
      const fmt = msg.format || 'docx';
      if (window.__chatflow_exporter) {
        window.__chatflow_exporter.exportChat(fmt)
          .then(() => sendResponse({ ok: true }))
          .catch(e => sendResponse({ ok: false, reason: String(e) }));
      } else {
        sendResponse({ ok: false, reason: 'exporter_not_ready' });
      }
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true; // async
  }

  if (msg.type === 'CHATFLOW_INJECT_PROMPT') {
    try {
      const text = msg.text || '';
      const sels = [
        '#prompt-textarea',
        '[data-id="root"] textarea',
        '[contenteditable="true"][data-placeholder]',
        '.ProseMirror[contenteditable="true"]',
        'rich-textarea .ql-editor',
        'div[contenteditable="true"]',
        'textarea',
        '[role="textbox"]',
      ];
      let injected = false;
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        el.focus();
        if (el.isContentEditable) {
          el.innerText = text;
        } else {
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          if (setter) setter.call(el, text); else el.value = text;
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        injected = true;
        break;
      }
      sendResponse({ ok: injected });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  if (msg.type === 'CHATFLOW_DOM_SCAN') {
    try {
      var results = [];
      var testSels = [
        // ChatGPT
        'div[data-message-author-role]',
        '[data-testid^="conversation-turn-"]',
        'article[data-testid]',
        'div[data-message-id]',
        // Claude
        '[data-testid="human-turn"]',
        '[data-testid="ai-turn"]',
        '[class*="font-user-message"]',
        '[class*="font-claude-response"]',
        // Gemini
        'user-query',
        'model-response',
        '[data-turn-id]',
        'message-content',
        // Grok
        '[data-testid*="message"]',
        '[class*="message-row"]',
        '[class*="chat-message"]',
        // Generic
        '[role="article"]',
        '[role="listitem"]',
        '[class*="turn-"]',
        '[class*="conversation-turn"]',
        '[data-testid*="turn"]',
        '[data-testid*="response"]',
        '[data-testid*="query"]',
      ];
      for (var ti = 0; ti < testSels.length; ti++) {
        try {
          var found = document.querySelectorAll(testSels[ti]).length;
          if (found > 0) results.push(found + 'x: ' + testSels[ti]);
        } catch(e) {}
      }
      var roleNodes = Array.from(document.querySelectorAll('[data-message-author-role]')).slice(0,4);
      var roleInfo = roleNodes.map(function(el) {
        return el.getAttribute('data-message-author-role') + ' <' + el.tagName.toLowerCase() + '>';
      });
      var main = document.querySelector('main');
      var mainInfo = main ? 'main.children=' + main.children.length : 'no main';
      sendResponse({ ok: true, selectors: results, roles: roleInfo, main: mainInfo });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  if (msg.type === 'CHATFLOW_DIAGNOSE') {
    try {
      var store = window.__chatflow_msgstore;
      var p     = window.__chatflow_platform;
      if (!store) { sendResponse({ ok: false, reason: 'store not ready' }); return true; }

      var preview = [];
      for (var pi = 0; pi < Math.min(5, store.index.length); pi++) {
        var entry = store.index[pi];
        var cached = store.getMessage(entry.messageId);
        var txt = (cached && cached.text) || entry.textPreview || '';
        preview.push({
          role:    entry.role || 'unknown',
          preview: txt.slice(0, 60).replace(/\n/g, ' ')
        });
      }

      var userCount = 0, asstCount = 0, unkCount = 0;
      store.index.forEach(function(m) {
        if (m.role === 'user') userCount++;
        else if (m.role === 'assistant') asstCount++;
        else unkCount++;
      });

      sendResponse({
        ok: true,
        data: {
          platform:  p ? p.name : 'unknown',
          total:     store.index.length,
          user:      userCount,
          assistant: asstCount,
          unknown:   unkCount,
          preview:   preview
        }
      });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  if (msg.type === 'CHATFLOW_DEBUG_TOGGLE') {
    const on = localStorage.getItem('CHATFLOW_DEBUG') === 'true';
    localStorage.setItem('CHATFLOW_DEBUG', String(!on));
    sendResponse({ ok: true, debug: !on });
    return true;
  }

  // ── Search messages from popup ───────────────────────────────────────────
  if (msg.type === 'CHATFLOW_SEARCH') {
    try {
      const q = (msg.query || '').toLowerCase().trim();
      if (!q) { sendResponse({ ok: true, results: [] }); return true; }
      const store = window.__chatflow_msgstore;
      if (!store) { sendResponse({ ok: false, reason: 'store_not_ready' }); return true; }
      const results = [];
      for (let i = 0; i < store.index.length && results.length < 50; i++) {
        const entry = store.index[i];
        const cached = store.getMessage(entry.messageId);
        const text = (cached && cached.text) || entry.textPreview || '';
        const idx = text.toLowerCase().indexOf(q);
        if (idx !== -1) {
          const start = Math.max(0, idx - 30);
          const snippet = text.slice(start, start + 100);
          results.push({
            index: i,
            messageId: entry.messageId,
            role: entry.role,
            snippet: (start > 0 ? '…' : '') + snippet + (start + 100 < text.length ? '…' : '')
          });
        }
      }
      sendResponse({ ok: true, results });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  // ── Scroll to a specific message ─────────────────────────────────────────
  if (msg.type === 'CHATFLOW_SCROLL_TO') {
    try {
      const p = window.__chatflow_platform;
      if (!p) { sendResponse({ ok: false }); return true; }
      const selectors = p.messageTurn || [];
      let allNodes = [];
      for (const sel of selectors) {
        allNodes.push(...document.querySelectorAll(sel));
      }
      const targetIdx = msg.index || 0;
      if (targetIdx < allNodes.length) {
        allNodes[targetIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
        allNodes[targetIdx].style.outline = '2px solid #6C6FFF';
        allNodes[targetIdx].style.outlineOffset = '2px';
        setTimeout(() => {
          allNodes[targetIdx].style.outline = '';
          allNodes[targetIdx].style.outlineOffset = '';
        }, 2000);
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, reason: 'index_out_of_range' });
      }
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  // ── Get pinned facts ─────────────────────────────────────────────────────
  if (msg.type === 'CHATFLOW_GET_PINS') {
    try {
      const pins = JSON.parse(localStorage.getItem('chatflow_pins') || '[]');
      sendResponse({ ok: true, pins });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  // ── Save pinned fact ─────────────────────────────────────────────────────
  if (msg.type === 'CHATFLOW_PIN') {
    try {
      const pins = JSON.parse(localStorage.getItem('chatflow_pins') || '[]');
      const pin = { id: 'pin-' + Date.now(), text: msg.text || '', createdAt: Date.now(), chatId: window.__chatflow_msgstore?.chatId || '' };
      pins.push(pin);
      localStorage.setItem('chatflow_pins', JSON.stringify(pins));
      sendResponse({ ok: true, pin });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  // ── Remove pinned fact ───────────────────────────────────────────────────
  if (msg.type === 'CHATFLOW_UNPIN') {
    try {
      let pins = JSON.parse(localStorage.getItem('chatflow_pins') || '[]');
      pins = pins.filter(p => p.id !== msg.pinId);
      localStorage.setItem('chatflow_pins', JSON.stringify(pins));
      sendResponse({ ok: true });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  // ── Toggle compact mode ──────────────────────────────────────────────────
  if (msg.type === 'CHATFLOW_COMPACT_TOGGLE') {
    try {
      const body = document.body;
      const isOn = body.classList.toggle('chatflow-compact-mode');
      localStorage.setItem('chatflow_compact', isOn ? '1' : '0');
      sendResponse({ ok: true, compact: isOn });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  // ── Get compact mode state ───────────────────────────────────────────────
  if (msg.type === 'CHATFLOW_COMPACT_STATE') {
    try {
      const isOn = document.body.classList.contains('chatflow-compact-mode');
      sendResponse({ ok: true, compact: isOn });
    } catch(e) {
      sendResponse({ ok: false, reason: String(e) });
    }
    return true;
  }

  return false;
});

// ── HUD ───────────────────────────────────────────────────────────────────────

class ChatFlowHUD {
  constructor() { this.el = null; this._timer = null; }

  inject() {
    if (document.getElementById('chatflow-hud')) return;

    const p     = window.__chatflow_platform;
    const color = p?.color || '#4F8EF7';
    const name  = p?.name  || 'AI';
    const tier  = window.__chatflow_license?.getTier() || 'free';
    const showTokens = tier === 'pro' || tier === 'trial';

    this.el = document.createElement('div');
    this.el.id = 'chatflow-hud';

    // Build HUD using safe DOM methods
    const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

    const inner = mk('div', 'cf-inner');
    const header = mk('div', 'cf-header');
    const dot = mk('span', 'cf-dot'); dot.style.background = color;
    const title = mk('span', 'cf-title');
    title.appendChild(document.createTextNode('ChatFlow '));
    title.appendChild(mk('span', 'cf-platform', name));
    const toggleBtn = mk('button', 'cf-toggle', '−');
    header.append(dot, title, toggleBtn);

    const body = mk('div', 'cf-body'); body.id = 'cf-body';

    if (showTokens) {
      const tokRow = mk('div', 'cf-row');
      tokRow.append(mk('span', 'cf-label', 'Tokens'), mk('span', 'cf-val', '—'));
      tokRow.lastChild.id = 'cf-tokens';
      const barWrap = mk('div', 'cf-bar-wrap');
      const bar = mk('div', 'cf-bar'); bar.id = 'cf-bar';
      barWrap.appendChild(bar);
      body.append(tokRow, barWrap);
    } else {
      const tokRow = mk('div', 'cf-row');
      tokRow.append(mk('span', 'cf-label', 'Tokens'), mk('span', 'cf-pro-badge', 'PRO'));
      body.appendChild(tokRow);
    }

    const msgRow = mk('div', 'cf-row');
    msgRow.append(mk('span', 'cf-label', 'Messages'), mk('span', 'cf-val', '—'));
    msgRow.lastChild.id = 'cf-msgs';
    const domRow = mk('div', 'cf-row');
    domRow.append(mk('span', 'cf-label', 'In DOM'), mk('span', 'cf-val', '—'));
    domRow.lastChild.id = 'cf-dom';

    const btnsRow = mk('div', 'cf-row cf-row-btns');
    const searchBtn = mk('button', 'cf-btn', '⌕'); searchBtn.id = 'cf-btn-search'; searchBtn.title = 'Search chat';
    const collapseBtn = mk('button', 'cf-btn', '⊟'); collapseBtn.id = 'cf-btn-collapse'; collapseBtn.title = 'Collapse long messages';
    const compactBtn = mk('button', 'cf-btn', '⊞'); compactBtn.id = 'cf-btn-compact'; compactBtn.title = 'Compact mode';
    btnsRow.append(searchBtn, collapseBtn, compactBtn);

    const privacy = mk('div', 'cf-privacy');
    privacy.append(mk('span', 'cf-privacy-icon', '🔒'), document.createTextNode(' 100% local \u2014 no data collected'));

    body.append(msgRow, domRow, btnsRow, privacy);
    inner.append(header, body);
    this.el.appendChild(inner);

    document.body.appendChild(this.el);

    // Toggle HUD collapse
    toggleBtn.addEventListener('click', () => {
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? '' : 'none';
      toggleBtn.textContent = hidden ? '−' : '+';
    });

    // Search button
    searchBtn.addEventListener('click', () => { toggleSearchOverlay(); });

    // Collapse long messages button
    collapseBtn.addEventListener('click', () => { toggleCollapseMessages(); });

    // Compact mode button
    compactBtn.addEventListener('click', () => {
      const isOn = document.body.classList.toggle('chatflow-compact-mode');
      localStorage.setItem('chatflow_compact', isOn ? '1' : '0');
    });

    this.update();
  }

  update() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._render(), 250);
  }

  _render() {
    const store  = window.__chatflow_msgstore;
    const tc     = window.__chatflow_tokens;
    const vs     = window.__chatflow_vscroll;
    if (!store || !tc) return;

    const stats   = store.getStats();
    const vsStats = vs?.getStats() || {};
    const live    = stats.total - stats.evicted;
    const coll    = vsStats.collapsedCount || 0;
    const tier    = window.__chatflow_license?.getTier() || 'free';
    const showTokens = tier === 'pro' || tier === 'trial';

    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('cf-msgs', stats.total);
    set('cf-dom',  `${Math.max(0, live - coll)} rendered`);

    if (showTokens) {
      set('cf-tokens', tc.formatCount(stats.totalTokens));
      const bar = document.getElementById('cf-bar');
      if (bar) {
        const pct = Math.min(100, tc.getUsagePercent(stats.totalTokens));
        bar.style.width = pct + '%';
        bar.className = 'cf-bar' + (pct > 80 ? ' danger' : pct > 60 ? ' warn' : '');
      }
    }
  }
}

// ── Search overlay ───────────────────────────────────────────────────────────

let searchOverlay = null;

function toggleSearchOverlay() {
  if (searchOverlay) {
    searchOverlay.remove();
    searchOverlay = null;
    return;
  }

  searchOverlay = document.createElement('div');
  searchOverlay.id = 'chatflow-search-overlay';
  const sBox = document.createElement('div'); sBox.className = 'cfs-box';
  const sHeader = document.createElement('div'); sHeader.className = 'cfs-header';
  const sInput = document.createElement('input'); sInput.type = 'text'; sInput.className = 'cfs-input'; sInput.placeholder = 'Search messages…';
  const sClose = document.createElement('button'); sClose.className = 'cfs-close'; sClose.textContent = '✕';
  sHeader.appendChild(sInput); sHeader.appendChild(sClose);
  const sResults = document.createElement('div'); sResults.className = 'cfs-results';
  sBox.appendChild(sHeader); sBox.appendChild(sResults);
  searchOverlay.appendChild(sBox);
  document.body.appendChild(searchOverlay);

  const input = sInput;
  const resultsEl = sResults;

  input.focus();

  let debounce = null;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => doSearch(input.value, resultsEl), 200);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { toggleSearchOverlay(); }
  });

  sClose.addEventListener('click', () => {
    toggleSearchOverlay();
  });
}

function doSearch(query, resultsEl) {
  query = (query || '').toLowerCase().trim();
  function cfsEmpty(msg) {
    const d = document.createElement('div'); d.className = 'cfs-empty'; d.textContent = msg;
    resultsEl.replaceChildren(d);
  }
  if (!query) { cfsEmpty('Type to search…'); return; }

  const store = window.__chatflow_msgstore;
  if (!store) { cfsEmpty('Store not ready'); return; }

  const results = [];
  for (let i = 0; i < store.index.length && results.length < 30; i++) {
    const entry = store.index[i];
    const cached = store.getMessage(entry.messageId);
    const text = (cached && cached.text) || entry.textPreview || '';
    const idx = text.toLowerCase().indexOf(query);
    if (idx !== -1) {
      const start = Math.max(0, idx - 40);
      const end = Math.min(text.length, idx + query.length + 40);
      const before = text.slice(start, idx);
      const match = text.slice(idx, idx + query.length);
      const after = text.slice(idx + query.length, end);
      results.push({
        domIndex: i,
        role: entry.role,
        before: (start > 0 ? '…' : '') + before,
        match,
        after: after + (end < text.length ? '…' : '')
      });
    }
  }

  if (!results.length) { cfsEmpty('No matches found'); return; }

  resultsEl.replaceChildren();
  results.forEach(r => {
    const roleLabel = r.role === 'user' ? 'You' : (window.__chatflow_platform?.name || 'AI');
    const roleSpan = document.createElement('span');
    roleSpan.className = 'cfs-role ' + r.role;
    roleSpan.textContent = roleLabel;
    const snippet = document.createElement('span');
    snippet.className = 'cfs-snippet';
    snippet.appendChild(document.createTextNode(r.before));
    const mark = document.createElement('mark');
    mark.textContent = r.match;
    snippet.appendChild(mark);
    snippet.appendChild(document.createTextNode(r.after));
    const item = document.createElement('div');
    item.className = 'cfs-item';
    item.dataset.idx = r.domIndex;
    item.appendChild(roleSpan);
    item.appendChild(snippet);
    item.addEventListener('click', () => {
      scrollToMessage(r.domIndex);
      toggleSearchOverlay();
    });
    resultsEl.appendChild(item);
  });
}

function scrollToMessage(index) {
  const p = window.__chatflow_platform;
  if (!p) return;
  const selectors = p.messageTurn || [];
  let allNodes = [];
  for (const sel of selectors) {
    allNodes.push(...document.querySelectorAll(sel));
  }
  if (index < allNodes.length) {
    allNodes[index].scrollIntoView({ behavior: 'smooth', block: 'center' });
    allNodes[index].style.outline = '2px solid #6C6FFF';
    allNodes[index].style.outlineOffset = '4px';
    allNodes[index].style.transition = 'outline 0.3s';
    setTimeout(() => {
      allNodes[index].style.outline = '';
      allNodes[index].style.outlineOffset = '';
    }, 2500);
  }
}

// ── Collapse long messages ───────────────────────────────────────────────────

let collapsedState = false;
const COLLAPSE_THRESHOLD = 600; // chars

function toggleCollapseMessages() {
  collapsedState = !collapsedState;

  const p = window.__chatflow_platform;
  if (!p) return;
  const selectors = p.messageTurn || [];

  for (const sel of selectors) {
    document.querySelectorAll(sel).forEach(node => {
      const textNode = p.getTextNode(node);
      if (!textNode) return;
      const text = textNode.innerText || '';

      if (collapsedState && text.length > COLLAPSE_THRESHOLD) {
        if (textNode.dataset.cfCollapsed) return; // already collapsed
        textNode.dataset.cfCollapsed = '1';
        textNode.dataset.cfOriginalHeight = textNode.style.maxHeight || '';
        textNode.style.maxHeight = '150px';
        textNode.style.overflow = 'hidden';
        textNode.style.position = 'relative';

        const btn = document.createElement('button');
        btn.className = 'cf-expand-btn';
        btn.textContent = 'Show more ▼';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (textNode.style.maxHeight === '150px') {
            textNode.style.maxHeight = 'none';
            textNode.style.overflow = '';
            btn.textContent = 'Show less ▲';
          } else {
            textNode.style.maxHeight = '150px';
            textNode.style.overflow = 'hidden';
            btn.textContent = 'Show more ▼';
          }
        });
        textNode.parentElement.insertBefore(btn, textNode.nextSibling);
      } else if (!collapsedState) {
        delete textNode.dataset.cfCollapsed;
        textNode.style.maxHeight = textNode.dataset.cfOriginalHeight || '';
        textNode.style.overflow = '';
        delete textNode.dataset.cfOriginalHeight;
        const btn = textNode.parentElement?.querySelector('.cf-expand-btn');
        if (btn) btn.remove();
      }
    });
  }
}

// ── Quick copy/export blocks ─────────────────────────────────────────────────
// Adds floating copy buttons to each message block

function injectQuickCopyButtons() {
  const p = window.__chatflow_platform;
  if (!p) return;
  const selectors = p.messageTurn || [];

  for (const sel of selectors) {
    document.querySelectorAll(sel).forEach(node => {
      if (node.querySelector('.cf-quick-actions')) return; // already injected

      const bar = document.createElement('div');
      bar.className = 'cf-quick-actions';

      const copyBtn = document.createElement('button');
      copyBtn.className = 'cf-qbtn';
      copyBtn.title = 'Copy message';
      copyBtn.textContent = '⎘';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const textNode = p.getTextNode(node);
        const text = textNode ? (textNode.innerText || '') : '';
        navigator.clipboard.writeText(text).then(() => {
          copyBtn.textContent = '✓';
          setTimeout(() => { copyBtn.textContent = '⎘'; }, 1200);
        });
      });

      const pinBtn = document.createElement('button');
      pinBtn.className = 'cf-qbtn';
      pinBtn.title = 'Pin as key fact';
      pinBtn.textContent = '📌';
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const textNode = p.getTextNode(node);
        const text = textNode ? (textNode.innerText || '').slice(0, 500) : '';
        if (!text.trim()) return;

        const pins = JSON.parse(localStorage.getItem('chatflow_pins') || '[]');
        const pin = { id: 'pin-' + Date.now(), text: text.trim(), createdAt: Date.now(), chatId: window.__chatflow_msgstore?.chatId || '' };
        pins.push(pin);
        localStorage.setItem('chatflow_pins', JSON.stringify(pins));
        pinBtn.textContent = '✓';
        setTimeout(() => { pinBtn.textContent = '📌'; }, 1200);
      });

      bar.appendChild(copyBtn);
      bar.appendChild(pinBtn);
      node.style.position = 'relative';
      node.appendChild(bar);
    });
  }
}

// ── Restore compact mode on load ─────────────────────────────────────────────

function restoreCompactMode() {
  if (localStorage.getItem('chatflow_compact') === '1') {
    document.body.classList.add('chatflow-compact-mode');
  }
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────

function bootstrap() {
  if (!document.body) { document.addEventListener('DOMContentLoaded', bootstrap); return; }

  restoreCompactMode();

  const hud = new ChatFlowHUD();
  window.__chatflow_hud = hud;
  hud.inject();

  window.__chatflow_msgstore?.on(type => {
    if (['add','evict','restore'].includes(type)) {
      hud.update();
      // Inject quick copy buttons on new messages
      setTimeout(injectQuickCopyButtons, 300);
    }
  });

  // Initial injection of quick copy buttons
  setTimeout(injectQuickCopyButtons, 1000);

  // Re-inject on DOM changes (new messages loaded)
  const copyObserver = new MutationObserver(() => {
    setTimeout(injectQuickCopyButtons, 200);
  });
  const mainEl = document.querySelector('main') || document.body;
  copyObserver.observe(mainEl, { childList: true, subtree: true });

  // Watchdog: re-inject HUD if ChatGPT's React removes it
  setInterval(() => {
    if (!document.getElementById('chatflow-hud')) {
      log()?.info('HUD was removed — re-injecting');
      hud.el = null;
      hud.inject();
    }
  }, 2000);

  window.__chatflow_observer?.start();
  log()?.info(`ChatFlow ready on ${window.__chatflow_platform?.name}`);
}

setTimeout(bootstrap, 400);

})();
