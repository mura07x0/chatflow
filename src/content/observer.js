(function() {
// src/content/observer.js — v2.0.0
// Fixed: navigation detection, chat switching, rescan timing

const log      = () => window.__chatflow_logger;
const msgStore = () => window.__chatflow_msgstore;
const vscroll  = () => window.__chatflow_vscroll;
const platform = () => window.__chatflow_platform;

function queryFirst(root, list) {
  if (!list) return null;
  for (const sel of list) {
    try { const el = root.querySelector(sel); if (el) return el; } catch {}
  }
  return null;
}

function queryAll(root, list) {
  if (!list || !list.length) return [];
  if (list.length === 1) {
    try { return Array.from(root.querySelectorAll(list[0])); } catch { return []; }
  }
  var seen = new Set();
  var all  = [];
  for (var i = 0; i < list.length; i++) {
    try {
      var els = root.querySelectorAll(list[i]);
      for (var j = 0; j < els.length; j++) {
        if (!seen.has(els[j])) { seen.add(els[j]); all.push(els[j]); }
      }
    } catch {}
  }
  return all;
}

// ── Parse one message node ────────────────────────────────────────────────────

function parseMessageNode(node) {
  const p = platform();
  if (!p) return null;

  if (p.shouldSkip && p.shouldSkip(node)) return null;

  let messageId = p.getMessageId(node);
  if (!messageId) {
    // Generate globally unique ID using tag name + global index among siblings of same type
    const tag = node.tagName ? node.tagName.toLowerCase() : 'el';
    const allSame = document.querySelectorAll(tag);
    let globalIdx = 0;
    for (let gi = 0; gi < allSame.length; gi++) {
      if (allSame[gi] === node) { globalIdx = gi; break; }
    }
    messageId = p.key + '-' + tag + '-' + globalIdx;
  }

  const role     = p.getRole(node);
  const textNode = p.getTextNode(node);

  let text = textNode ? (textNode.innerText || '').trim() : '';
  if (!text) text = (node.innerText || '').trim();

  // Remove "Copy" / "Copy code" button labels that leak into innerText
  text = text.replace(/^Copy code$/gm, '').replace(/^Copy$/gm, '');
  text = text.replace(/\n\n\n+/g, '\n\n').trim();

  const html = (textNode && textNode !== node)
    ? (textNode.innerHTML || '')
    : (node.innerHTML || '');

  return { messageId, role, text, html };
}

function findScrollContainer() {
  return queryFirst(document, platform() && platform().scrollContainer);
}

// ── Main observer ─────────────────────────────────────────────────────────────

class ChatObserver {
  constructor() {
    this._mutationObs    = null;
    this._currentURL     = null;
    this._currentChatId  = null;
    this._container      = null;
    this._initRetries    = 0;
    this._maxRetries     = 30;
    this._processedNodes = new WeakSet();
    this._nodeIds        = new Set();
    this._evictTimer     = null;
    this._scanTimers     = [];
  }

  start() {
    this._currentURL    = location.href;
    this._currentChatId = (platform() && platform().getChatId()) || ('chat-' + Date.now());
    msgStore() && msgStore().setChatId(this._currentChatId);
    this._tryInit();
    this._watchNavigation();
    log() && log().info('ChatObserver started on ' + (platform() && platform().name));
  }

  stop() {
    this._mutationObs && this._mutationObs.disconnect();
    this._mutationObs = null;
    this._scanTimers.forEach(t => clearTimeout(t));
    this._scanTimers = [];
  }

  _tryInit() {
    const container = findScrollContainer();
    if (!container) {
      if (this._initRetries < this._maxRetries) {
        this._initRetries++;
        setTimeout(() => this._tryInit(), this._initRetries < 10 ? 500 : 1000);
      }
      return;
    }
    this._container   = container;
    this._initRetries = 0;
    vscroll() && vscroll().init(container);
    this._scanExistingMessages();
    this._setupMutationObserver();
    this._setupScrollRescan(container);
    log() && log().info('Observer attached on ' + (platform() && platform().name));
  }

  _scanExistingMessages() {
    // Clear any pending scan timers from previous chat
    this._scanTimers.forEach(t => clearTimeout(t));
    this._scanTimers = [];

    this._doScan();
    // Rescan multiple times — SPAs lazy-load/render messages asynchronously
    var self = this;
    var delays = [300, 800, 1500, 2500, 4000, 6000, 10000];
    delays.forEach(function(d) {
      self._scanTimers.push(setTimeout(function() { self._doScan(); }, d));
    });
  }

  _doScan() {
    var p = platform();
    if (!p) return;
    var nodes = queryAll(document, p.messageTurn || []);

    // If platform selectors found very few, try auto-discovery
    if (nodes.length < 4 && !this._discoveryDone) {
      var discovered = this._autoDiscoverMessages();
      if (discovered.length > nodes.length) {
        nodes = discovered;
        log() && log().info('[DISCOVERY] Found ' + nodes.length + ' messages via auto-discovery');
      }
    }

    if (!nodes.length) return;

    // Sort by DOM order
    var sorted = nodes.slice().sort(function(a, b) {
      var pos = a.compareDocumentPosition(b);
      return (pos & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
    });

    var newCount = 0;
    for (var i = 0; i < sorted.length; i++) {
      var wasNew = this._processMessageNode(sorted[i]);
      if (wasNew) newCount++;
    }

    if (newCount > 0) {
      var store = msgStore();
      if (store && log()) {
        var total = store.index.length;
        var users = store.index.filter(function(m) { return m.role === 'user'; }).length;
        var asstN = store.index.filter(function(m) { return m.role === 'assistant'; }).length;
        log().info('[SCAN] total=' + total + ' user=' + users + ' asst=' + asstN + ' (new:' + newCount + ')');
      }
      this._scheduleEviction();
      window.__chatflow_hud && window.__chatflow_hud.update();
    }
  }

  // Auto-discover message elements when platform selectors fail
  _autoDiscoverMessages() {
    // Strategy: find a container with many similar sibling elements that have text
    // This works on any chat UI regardless of specific class names

    // Candidate selectors that work across many chat UIs
    var candidateSelectors = [
      // Generic turn/message patterns
      '[data-turn-id]',
      '[data-message-id]',
      '[data-testid*="message"]',
      '[data-testid*="turn"]',
      '[data-testid*="query"]',
      '[data-testid*="response"]',
      // Role-based
      '[role="article"]',
      '[role="listitem"]',
      '[role="row"]',
      // Common class patterns
      '[class*="turn-"]',
      '[class*="message-"]',
      '[class*="chat-turn"]',
      '[class*="conversation-turn"]',
      '[class*="response-container"]',
      '[class*="query-container"]',
    ];

    var best = [];
    for (var i = 0; i < candidateSelectors.length; i++) {
      try {
        var found = document.querySelectorAll(candidateSelectors[i]);
        // Filter to elements with actual text content
        var withText = [];
        for (var j = 0; j < found.length; j++) {
          var t = (found[j].innerText || '').trim();
          if (t.length > 5) withText.push(found[j]);
        }
        if (withText.length > best.length) {
          best = withText;
          log() && log().info('[DISCOVERY] Candidate: ' + candidateSelectors[i] + ' → ' + withText.length + ' elements');
        }
      } catch (e) {}
    }

    // Fallback: find the deepest container with many direct children that have text
    if (best.length < 4) {
      var containers = document.querySelectorAll('main, [role="main"], [class*="conversation"], [class*="chat-"]');
      for (var ci = 0; ci < containers.length; ci++) {
        var container = containers[ci];
        // Walk down to find the element with the most direct-child text blocks
        var walker = [container];
        while (walker.length > 0) {
          var current = walker.shift();
          var textChildren = [];
          for (var k = 0; k < current.children.length; k++) {
            var child = current.children[k];
            var ct = (child.innerText || '').trim();
            if (ct.length > 10 && child.children.length > 0) {
              textChildren.push(child);
            }
          }
          if (textChildren.length > best.length && textChildren.length >= 4) {
            best = textChildren;
            log() && log().info('[DISCOVERY] Container children: ' + best.length + ' from ' + current.tagName + '.' + (current.className || '').slice(0, 40));
          }
          // Go deeper into children with many children
          for (var wi = 0; wi < current.children.length; wi++) {
            if (current.children[wi].children.length >= 4) {
              walker.push(current.children[wi]);
            }
          }
        }
      }
    }

    if (best.length >= 4) {
      this._discoveryDone = true;
      // Update platform messageTurn dynamically
      this._discoveredNodes = new Set(best);
    }

    return best;
  }

  _processMessageNode(node) {
    if (this._processedNodes.has(node)) return;
    if (!(node.innerText || '').trim()) return;

    var parsed = parseMessageNode(node);

    // If platform parser fails (e.g. auto-discovered node), use generic parsing
    if (!parsed && this._discoveredNodes && this._discoveredNodes.has(node)) {
      parsed = this._genericParseNode(node);
    }
    if (!parsed) return;

    const { messageId, role, text, html } = parsed;
    if (!text.trim()) return;

    if (this._nodeIds.has(messageId)) {
      this._processedNodes.add(node);
      return;
    }

    this._processedNodes.add(node);
    this._nodeIds.add(messageId);
    node.dataset.chatflowId = messageId;

    const isNew = msgStore() && msgStore().addMessage(messageId, role, text, html);
    if (isNew) {
      vscroll() && vscroll().registerMessage(messageId, node);
    }
    return !!isNew;
  }

  // Generic parser for auto-discovered nodes
  _genericParseNode(node) {
    var text = (node.innerText || '').trim();
    if (!text || text.length < 3) return null;

    // Remove common button labels
    text = text.replace(/^Copy code$/gm, '').replace(/^Copy$/gm, '').replace(/\n\n\n+/g, '\n\n').trim();
    if (!text) return null;

    // Try to determine role from DOM hints
    var role = 'assistant';
    var attrs = (node.className || '') + ' ' + (node.getAttribute('data-testid') || '') + ' ' + (node.getAttribute('data-role') || '');
    attrs = attrs.toLowerCase();
    if (attrs.includes('user') || attrs.includes('human') || attrs.includes('query')) {
      role = 'user';
    }
    // Check parent for role hints
    var parent = node.parentElement;
    for (var pi = 0; pi < 3 && parent; pi++) {
      var pc = ((parent.className || '') + ' ' + (parent.getAttribute('data-testid') || '')).toLowerCase();
      if (pc.includes('user') || pc.includes('human') || pc.includes('query')) { role = 'user'; break; }
      if (pc.includes('assistant') || pc.includes('model') || pc.includes('response') || pc.includes('bot')) { role = 'assistant'; break; }
      parent = parent.parentElement;
    }

    // If still ambiguous, use sibling alternation (chat = user/assistant alternating)
    if (role === 'assistant') {
      var siblings = node.parentElement ? Array.from(node.parentElement.children) : [];
      var idx = siblings.indexOf(node);
      if (idx >= 0 && idx % 2 === 0) role = 'user';
    }

    // Generate unique ID
    var parentEl = node.parentElement;
    var idx = parentEl ? Array.from(parentEl.children).indexOf(node) : 0;
    var chatPath = location.pathname.replace(/\//g, '-');
    var messageId = platform().key + '-disc-' + chatPath + '-' + idx + '-' + text.length;

    return {
      messageId: messageId,
      role: role,
      text: text,
      html: node.innerHTML || ''
    };
  }

  _setupMutationObserver() {
    // Disconnect old observer if any
    if (this._mutationObs) this._mutationObs.disconnect();

    this._mutationObs = new MutationObserver((mutations) => {
      let hasNew = false;
      for (const mut of mutations) {
        for (const node of mut.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (this._isMessageNode(node)) {
            this._watchUntilStable(node);
            hasNew = true;
          } else if (node.querySelectorAll) {
            // Check if added subtree contains message nodes
            const p = platform();
            if (p) {
              for (const sel of (p.messageTurn || [])) {
                try {
                  const found = node.querySelectorAll(sel);
                  for (let i = 0; i < found.length; i++) {
                    if (!this._processedNodes.has(found[i])) {
                      this._watchUntilStable(found[i]);
                      hasNew = true;
                    }
                  }
                } catch {}
              }
            }
          }
        }
      }
      if (hasNew) this._scheduleEviction();
    });
    this._mutationObs.observe(document.body, { childList: true, subtree: true });
  }

  _watchUntilStable(node) {
    if (this._processedNodes.has(node)) return;
    let last = 0, stable = 0;
    const check = () => {
      const len = (node.innerText || '').length;
      if (len === last && len > 0) { stable++; }
      else { stable = 0; last = len; }
      if (stable >= 3) { this._processMessageNode(node); }
      else if (stable < 20) { setTimeout(check, 400); }
    };
    setTimeout(check, 300);
  }

  _isMessageNode(node) {
    const p = platform();
    if (!p) return false;
    return (p.messageTurn || []).some(function(sel) {
      try { return node.matches(sel); } catch { return false; }
    });
  }

  _setupScrollRescan(container) {
    var self = this;
    var scrollTimer = null;
    var lastScrollTop = 0;
    var target = container || window;

    target.addEventListener('scroll', function() {
      var scrollTop = container ? container.scrollTop : window.scrollY;
      var scrolledUp = scrollTop < lastScrollTop;
      lastScrollTop = scrollTop;

      if (scrolledUp) {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(function() {
          self._doScan();
        }, 600);
      }
    }, { passive: true });
  }

  _scheduleEviction() {
    clearTimeout(this._evictTimer);
    this._evictTimer = setTimeout(async () => {
      const n = await (msgStore() && msgStore().evictOldMessages());
      if (n > 0 && window.__chatflow_hud) window.__chatflow_hud.update();
    }, 2000);
  }

  _watchNavigation() {
    // Watch URL changes via multiple methods for full SPA coverage
    const orig = history.pushState.bind(history);
    history.pushState = (...args) => { orig(...args); this._checkNavigate(); };
    const origReplace = history.replaceState.bind(history);
    history.replaceState = (...args) => { origReplace(...args); this._checkNavigate(); };
    window.addEventListener('popstate', () => this._checkNavigate());

    // Poll as backup — catches all edge cases
    setInterval(() => this._checkNavigate(), 800);
  }

  _checkNavigate() {
    const url = location.href;
    if (url === this._currentURL) return;

    const oldURL = this._currentURL;
    this._currentURL = url;

    const newId = (platform() && platform().getChatId()) || ('chat-' + Date.now());

    // Always reset if URL path changed (even if chatId fallback is the same)
    const oldPath = oldURL ? new URL(oldURL).pathname : '';
    const newPath = new URL(url).pathname;
    if (newPath === oldPath) return;

    log() && log().info('Navigation: ' + oldPath + ' → ' + newPath + ' (chat: ' + newId + ')');

    this._currentChatId  = newId;
    this._processedNodes = new WeakSet();
    this._nodeIds        = new Set();
    this._discoveryDone  = false;
    this._discoveredNodes = null;

    // Clear pending scan timers
    this._scanTimers.forEach(t => clearTimeout(t));
    this._scanTimers = [];

    // Reset store
    msgStore() && msgStore().setChatId(newId);

    // Disconnect and reconnect observer
    if (this._mutationObs) this._mutationObs.disconnect();
    vscroll() && vscroll().destroy();

    // Wait for new DOM to render, then reinitialize with multiple attempts
    this._initRetries = 0;
    var self = this;
    var initDelays = [300, 800, 1500, 2500, 4000];
    initDelays.forEach(function(d) {
      self._scanTimers.push(setTimeout(function() {
        if (!self._container || !document.body.contains(self._container)) {
          self._tryInit();
        } else {
          self._doScan();
        }
      }, d));
    });

    // Update HUD immediately to show 0
    window.__chatflow_hud && window.__chatflow_hud.update();
  }
}

window.__chatflow_observer = new ChatObserver();

})();
