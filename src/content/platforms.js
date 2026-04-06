(function() {
// src/content/platforms.js — v2.0.0
// Updated selectors, fixed Claude message IDs, added Grok

const PLATFORMS = {

  // ── ChatGPT ────────────────────────────────────────────────────────────────
  chatgpt: {
    name: 'ChatGPT',
    color: '#10a37f',
    match: () => location.hostname.includes('chatgpt.com') || location.hostname.includes('chat.openai.com'),

    getChatId: () => {
      const m = location.pathname.match(/\/c\/([a-zA-Z0-9-]+)/);
      return m ? m[1] : ('chatgpt-' + location.pathname.replace(/\//g, '-') || 'chatgpt-home');
    },

    scrollContainer: ['main', '[role="presentation"]'],

    messageTurn: [
      'div[data-message-author-role]',
      'article[data-testid^="conversation-turn-"]',
    ],

    getRole: (node) => {
      const r = node.getAttribute('data-message-author-role');
      if (r === 'user' || r === 'assistant') return r;
      // fallback for article wrapper
      const inner = node.querySelector('[data-message-author-role]');
      if (inner) {
        const r2 = inner.getAttribute('data-message-author-role');
        if (r2 === 'user' || r2 === 'assistant') return r2;
      }
      return 'assistant';
    },

    getMessageId: (node) => {
      const id = node.getAttribute('data-message-id');
      if (id) return id;
      const inner = node.querySelector('[data-message-id]');
      if (inner) return inner.getAttribute('data-message-id');
      const turn = node.closest('[data-testid^="conversation-turn-"]') || node;
      const testid = turn.getAttribute('data-testid');
      if (testid) return testid;
      return null;
    },

    getTextNode: (node) => {
      const role = node.getAttribute('data-message-author-role');
      if (role === 'user') {
        return node.querySelector('.whitespace-pre-wrap')
          || node.querySelector('[class*="whitespace-pre"]')
          || node.querySelector('[class*="text-message"]')
          || node;
      }
      return node.querySelector('[class*="markdown"]')
        || node.querySelector('[class*="prose"]')
        || node;
    },

    shouldSkip: (node) => {
      const t = (node.innerText || '').trim();
      return !t || t.length < 2;
    },
  },

  // ── Claude ─────────────────────────────────────────────────────────────────
  claude: {
    name: 'Claude',
    color: '#d97706',
    match: () => location.hostname.includes('claude.ai'),

    getChatId: () => {
      const m = location.pathname.match(/\/chat\/([a-zA-Z0-9-]+)/);
      return m ? m[1] : ('claude-' + location.pathname.replace(/\//g, '-') || 'claude-home');
    },

    scrollContainer: [
      '[class*="overflow-y-scroll"]',
      '[class*="overflow-y-auto"]',
      '[class*="ReactVirtualized"]',
      'main',
    ],

    messageTurn: [
      '[data-testid="human-turn"]',
      '[data-testid="ai-turn"]',
      '[class*="font-user-message"]',
      '[class*="font-claude-response"]',
    ],

    getRole: (node) => {
      const t = node.getAttribute('data-testid') || '';
      if (t === 'human-turn') return 'user';
      if (t === 'ai-turn')    return 'assistant';
      const cls = node.className || '';
      if (cls.includes('font-user-message'))    return 'user';
      if (cls.includes('font-claude-response')) return 'assistant';
      return 'assistant';
    },

    getMessageId: (node) => {
      // Include chat path in ID to prevent collisions across chats
      const chatId = location.pathname.replace(/\//g, '-');
      const parent = node.parentElement;
      const idx    = parent ? Array.from(parent.children).indexOf(node) : 0;
      // Also use a content hash to distinguish
      const text = (node.innerText || '').slice(0, 50).replace(/\s+/g, '');
      const hash = text.length > 0 ? '-h' + text.length : '';
      return 'claude-' + chatId + '-msg-' + idx + hash;
    },

    getTextNode: (node) => {
      const cls = node.className || '';
      const t = node.getAttribute('data-testid') || '';
      if (cls.includes('font-user-message') || t === 'human-turn') {
        return node.querySelector('[class*="whitespace-pre"]')
          || node.querySelector('p')
          || node;
      }
      return node.querySelector('[class*="prose"]')
        || node.querySelector('[class*="markdown"]')
        || node.querySelector('p')
        || node;
    },

    shouldSkip: (node) => !(node.innerText || '').trim(),
  },

  // ── Gemini ─────────────────────────────────────────────────────────────────
  gemini: {
    name: 'Gemini',
    color: '#4285f4',
    match: () => location.hostname.includes('gemini.google.com'),

    getChatId: () => {
      const m = location.pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
      return m ? m[1] : ('gemini-' + location.pathname.replace(/\//g, '-') || 'gemini-home');
    },

    scrollContainer: ['main.chat-app', 'main', 'infinite-scroller'],

    messageTurn: [
      'user-query',
      'model-response',
      'message-content',
    ],

    getRole: (node) => {
      const tag = node.tagName ? node.tagName.toLowerCase() : '';
      if (tag === 'user-query') return 'user';
      if (tag === 'model-response') return 'assistant';
      if (tag === 'message-content') {
        // Check parent: is it inside user-query or model-response?
        const pq = node.closest('user-query');
        if (pq) return 'user';
        return 'assistant';
      }
      return 'assistant';
    },

    getMessageId: (node) => {
      // Gemini custom elements don't have IDs — use tag + DOM position globally
      const tag = node.tagName ? node.tagName.toLowerCase() : 'el';
      const all = document.querySelectorAll(tag);
      let idx = 0;
      for (let i = 0; i < all.length; i++) {
        if (all[i] === node) { idx = i; break; }
      }
      return 'gemini-' + tag + '-' + idx;
    },

    getTextNode: (node) => {
      return node.querySelector('message-content')
        || node.querySelector('[class*="markdown"]')
        || node.querySelector('[class*="response-text"]')
        || node.querySelector('p')
        || node;
    },

    shouldSkip: (node) => !(node.innerText || '').trim(),
  },

  // ── Grok ──────────────────────────────────────────────────────────────────
  grok: {
    name: 'Grok',
    color: '#1DA1F2',
    match: () => location.hostname.includes('grok.com') || (location.hostname.includes('x.com') && location.pathname.includes('/i/grok')),

    getChatId: () => {
      const m = location.pathname.match(/\/(?:chat|conversation|c)\/([a-zA-Z0-9_-]+)/);
      return m ? m[1] : ('grok-' + location.pathname.replace(/\//g, '-') || 'grok-home');
    },

    scrollContainer: [
      '.overflow-y-auto',
      '[class*="overflow-y-auto"]',
      'main',
    ],

    // From DOM scan: 21x [class*=message], 30x [class*=prose]
    messageTurn: [
      '[class*="message"]',
    ],

    getRole: (node) => {
      // Walk up to find role hints in class names
      let el = node;
      for (let i = 0; i < 5 && el; i++) {
        const cls = (el.className || '').toLowerCase();
        const tid = (el.getAttribute('data-testid') || '').toLowerCase();
        const all = cls + ' ' + tid;
        if (all.includes('user') || all.includes('human')) return 'user';
        if (all.includes('assistant') || all.includes('bot') || all.includes('grok')) return 'assistant';
        el = el.parentElement;
      }
      // Check if node contains a prose/markdown child (likely assistant)
      if (node.querySelector('[class*="prose"]') || node.querySelector('[class*="markdown"]')) return 'assistant';
      return 'user';
    },

    getMessageId: (node) => {
      // Use global position among all message elements
      const all = document.querySelectorAll('[class*="message"]');
      let idx = 0;
      for (let i = 0; i < all.length; i++) {
        if (all[i] === node) { idx = i; break; }
      }
      return 'grok-msg-' + idx;
    },

    getTextNode: (node) => {
      return node.querySelector('[class*="prose"]')
        || node.querySelector('[class*="markdown"]')
        || node.querySelector('p')
        || node;
    },

    shouldSkip: (node) => {
      const t = (node.innerText || '').trim();
      // Skip tiny elements (buttons, icons) and elements that are just containers
      return !t || t.length < 5;
    },
  },
};

function detectPlatform() {
  for (var key in PLATFORMS) {
    if (PLATFORMS[key].match()) {
      return Object.assign({ key: key }, PLATFORMS[key]);
    }
  }
  return Object.assign({ key: 'unknown' }, PLATFORMS.chatgpt, { name: 'Unknown' });
}

window.__chatflow_platform = detectPlatform();
if (window.__chatflow_logger) {
  window.__chatflow_logger.info('Platform: ' + window.__chatflow_platform.name);
}

})();
