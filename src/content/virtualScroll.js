(function() {

// src/content/virtualScroll.js
// Virtual scroll engine for ChatGPT.
//
// Strategy: IntersectionObserver + sentinel nodes.
// We do NOT rebuild the DOM — we observe when messages enter/leave the
// viewport and evict/restore their content, replacing invisible messages
// with lightweight placeholder divs that preserve scroll height.
//
// This is intentionally non-destructive: we never remove ChatGPT's own
// React-managed nodes, only manipulate their visibility and content.

const log = () => window.__chatflow_logger;
const msgStore = () => window.__chatflow_msgstore;

// Placeholder height when message content is evicted
const PLACEHOLDER_MIN_H = 80;

// How far outside viewport to keep messages rendered (px)
const RENDER_MARGIN = 1200;

// Debounce scroll handler
const SCROLL_DEBOUNCE_MS = 120;

// ─── Sentinel node used for "load more" detection ────────────────────────────

function createSentinel(id) {
  const el = document.createElement('div');
  el.className = 'chatflow-sentinel';
  el.dataset.sentinelId = id;
  el.style.cssText = 'height:1px;width:100%;pointer-events:none;';
  return el;
}

// ─── Placeholder that holds vertical space when a message is collapsed ───────

function createPlaceholder(messageId, estimatedHeight) {
  const el = document.createElement('div');
  el.className = 'chatflow-placeholder';
  el.dataset.messageId = messageId;
  el.style.cssText = `
    height: ${Math.max(PLACEHOLDER_MIN_H, estimatedHeight)}px;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    padding: 0 1rem;
    opacity: 0.4;
    cursor: pointer;
  `;

  const label = document.createElement('span');
  label.className = 'chatflow-placeholder-label';
  label.textContent = '…';
  el.appendChild(label);

  el.addEventListener('click', () => {
    window.__chatflow_vscroll?.restoreAt(messageId);
  });

  return el;
}

// ─── Main VirtualScroll class ─────────────────────────────────────────────────

class VirtualScroll {
  constructor() {
    this.enabled = false;
    this.container = null;         // The scrollable chat container
    this.topSentinel = null;       // Fires when user scrolls near top
    this.messageNodes = new Map(); // messageId -> { node, placeholder, height, collapsed }

    this._scrollRAF = null;
    this._boundOnScroll = this._onScroll.bind(this);
    this._intersectionObs = null;
    this._resizeObs = null;

    // Stats for the HUD
    this.stats = {
      collapsedCount: 0,
      savedNodes: 0
    };
  }

  // ─── Init ─────────────────────────────────────────────────────────────────

  init(container) {
    if (this.enabled) return;
    this.container = container;
    this.enabled = true;

    this._setupIntersectionObserver();
    this._setupResizeObserver();
    this._setupScrollListener();
    this._setupTopSentinel();

    log()?.info('VirtualScroll: initialized on', container);
  }

  destroy() {
    this.enabled = false;
    this._intersectionObs?.disconnect();
    this._resizeObs?.disconnect();
    this.container?.removeEventListener('scroll', this._boundOnScroll, { passive: true });
    this.topSentinel?.remove();
    this.messageNodes.clear();
  }

  // ─── Register a message node ─────────────────────────────────────────────

  registerMessage(messageId, node) {
    if (this.messageNodes.has(messageId)) return;

    const height = node.getBoundingClientRect().height || PLACEHOLDER_MIN_H;
    this.messageNodes.set(messageId, {
      node,
      placeholder: null,
      height,
      collapsed: false
    });

    // Observe for visibility changes
    this._intersectionObs?.observe(node);
    this._resizeObs?.observe(node);
  }

  unregisterMessage(messageId) {
    const entry = this.messageNodes.get(messageId);
    if (!entry) return;
    this._intersectionObs?.unobserve(entry.node);
    this._resizeObs?.unobserve(entry.node);
    this.messageNodes.delete(messageId);
  }

  // ─── Collapse (evict) a message node ─────────────────────────────────────

  collapseMessage(messageId) {
    const entry = this.messageNodes.get(messageId);
    if (!entry || entry.collapsed) return;

    const { node } = entry;

    // Capture rendered height before collapsing
    entry.height = node.getBoundingClientRect().height || entry.height;

    // Create placeholder preserving height
    const placeholder = createPlaceholder(messageId, entry.height);
    entry.placeholder = placeholder;

    // Insert placeholder before the node, then hide node
    node.parentNode?.insertBefore(placeholder, node);
    node.style.cssText = 'display:none!important;contain:strict;';
    node.setAttribute('data-chatflow-collapsed', 'true');

    entry.collapsed = true;
    this.stats.collapsedCount++;
    this.stats.savedNodes++;

    log()?.debug(`Collapsed message ${messageId} (${Math.round(entry.height)}px saved)`);
  }

  // ─── Restore a message node ───────────────────────────────────────────────

  expandMessage(messageId) {
    const entry = this.messageNodes.get(messageId);
    if (!entry || !entry.collapsed) return;

    const { node, placeholder } = entry;

    // Remove placeholder
    placeholder?.remove();
    entry.placeholder = null;

    // Restore visibility
    node.style.cssText = '';
    node.removeAttribute('data-chatflow-collapsed');

    entry.collapsed = false;
    this.stats.collapsedCount = Math.max(0, this.stats.collapsedCount - 1);

    log()?.debug(`Expanded message ${messageId}`);
  }

  // Restore by messageId (called from placeholder click)
  restoreAt(messageId) {
    this.expandMessage(messageId);
    const entry = this.messageNodes.get(messageId);
    entry?.node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // ─── Collapse all messages outside the render margin ─────────────────────

  cullDistantMessages() {
    if (!this.container) return;

    const containerRect = this.container.getBoundingClientRect();
    const viewTop = containerRect.top - RENDER_MARGIN;
    const viewBottom = containerRect.bottom + RENDER_MARGIN;

    let collapsed = 0;
    let expanded = 0;

    for (const [messageId, entry] of this.messageNodes) {
      if (entry.collapsed) continue;

      const rect = entry.node.getBoundingClientRect();
      const inRange = rect.bottom >= viewTop && rect.top <= viewBottom;

      if (!inRange) {
        this.collapseMessage(messageId);
        collapsed++;
      }
    }

    if (collapsed > 0) {
      log()?.debug(`Culled ${collapsed} distant messages`);
    }
  }

  // Expand messages that are now in range (called on scroll)
  revealNearbyMessages() {
    if (!this.container) return;

    const containerRect = this.container.getBoundingClientRect();
    const viewTop = containerRect.top - RENDER_MARGIN;
    const viewBottom = containerRect.bottom + RENDER_MARGIN;

    for (const [messageId, entry] of this.messageNodes) {
      if (!entry.collapsed || !entry.placeholder) continue;

      const rect = entry.placeholder.getBoundingClientRect();
      const inRange = rect.bottom >= viewTop && rect.top <= viewBottom;

      if (inRange) {
        this.expandMessage(messageId);
      }
    }
  }

  // ─── Observers ────────────────────────────────────────────────────────────

  _setupIntersectionObserver() {
    this._intersectionObs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const node = entry.target;
          const messageId = node.dataset.chatflowId;
          if (!messageId) continue;

          // When a message leaves the intersection zone, note it
          // (actual collapse happens on scroll — we just track visibility)
          const storeEntry = this.messageNodes.get(messageId);
          if (storeEntry) {
            storeEntry.isVisible = entry.isIntersecting;
          }
        }
      },
      {
        root: this.container,
        rootMargin: `${RENDER_MARGIN}px 0px`,
        threshold: 0
      }
    );
  }

  _setupResizeObserver() {
    this._resizeObs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const node = entry.target;
        const messageId = node.dataset.chatflowId;
        if (!messageId) continue;

        const storeEntry = this.messageNodes.get(messageId);
        if (storeEntry && !storeEntry.collapsed) {
          storeEntry.height = entry.contentRect.height;
        }
      }
    });
  }

  _setupScrollListener() {
    const target = this.container || window;
    target.addEventListener('scroll', this._boundOnScroll, { passive: true });
  }

  _setupTopSentinel() {
    // Sentinel at the top of the chat container
    // When it becomes visible (user scrolled to top), trigger restore
    this.topSentinel = createSentinel('top');

    const topObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          log()?.debug('Top sentinel visible — restoring upper messages');
          this.revealNearbyMessages();
        }
      },
      { root: this.container, rootMargin: '200px 0px', threshold: 0 }
    );

    // Insert sentinel at the very top of the conversation
    const firstMsg = this.container?.querySelector('[data-chatflow-id]');
    if (firstMsg) {
      firstMsg.parentNode?.insertBefore(this.topSentinel, firstMsg);
    } else {
      this.container?.prepend(this.topSentinel);
    }

    topObserver.observe(this.topSentinel);
  }

  // ─── Scroll handler ───────────────────────────────────────────────────────

  _onScroll() {
    if (this._scrollRAF) return; // already scheduled
    this._scrollRAF = requestAnimationFrame(() => {
      this._scrollRAF = null;
      this.revealNearbyMessages();
      this._scheduleCull();
    });
  }

  _cullTimer = null;
  _scheduleCull() {
    clearTimeout(this._cullTimer);
    this._cullTimer = setTimeout(() => {
      this.cullDistantMessages();
    }, SCROLL_DEBOUNCE_MS * 3);
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  getStats() {
    return {
      ...this.stats,
      total: this.messageNodes.size,
      enabled: this.enabled
    };
  }
}

window.__chatflow_vscroll = new VirtualScroll();


})();
