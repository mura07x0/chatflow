(function() {

// src/content/messageStore.js
// In-memory ordered store for the current chat's messages.
// Evicted messages go to IndexedDB via storage.js

const log = () => window.__chatflow_logger;
const store = () => window.__chatflow_storage;
const tokens = () => window.__chatflow_tokens;

// How many messages to keep live in DOM
const LIVE_WINDOW = 30;
// Keep this many in memory above the live window (fast restore on scroll up)
const MEMORY_BUFFER = 20;

class MessageStore {
  constructor() {
    this.chatId = null;

    // Full ordered list of all message metadata (lightweight)
    this.index = [];  // [{ messageId, role, textPreview, tokenCount, domIndex, evicted }]

    // Full text of messages in memory (live window + buffer)
    this.memoryCache = new Map(); // messageId -> { text, html, role, timestamp }

    this.totalTokens = 0;
    this._listeners = new Set();
  }

  setChatId(chatId) {
    if (this.chatId === chatId) return;
    this.chatId = chatId;
    this.index = [];
    this.memoryCache.clear();
    this.totalTokens = 0;
    log()?.info(`MessageStore: switched to chat ${chatId}`);
  }

  // ─── Adding messages ──────────────────────────────────────────────────────

  addMessage(messageId, role, text, html) {
    if (this.index.find(m => m.messageId === messageId)) return false;

    const tokenCount = tokens()?.estimateCached(messageId, text) ?? 0;
    const entry = {
      messageId,
      role,
      textPreview: text.slice(0, 80),
      tokenCount,
      domIndex: this.index.length,
      evicted: false,
      timestamp: Date.now()
    };

    this.index.push(entry);
    this.memoryCache.set(messageId, { text, html, role, timestamp: entry.timestamp });
    this.totalTokens += tokenCount;

    log()?.debug(`Added message ${messageId} (${role}, ~${tokenCount} tokens)`);
    this._notify('add', entry);
    return true;
  }

  // ─── Eviction (move old messages out of live DOM) ─────────────────────────

  getEvictionCandidates() {
    // Messages outside the live window, not pinned, not bookmarked
    if (this.index.length <= LIVE_WINDOW) return [];
    return this.index
      .slice(0, this.index.length - LIVE_WINDOW)
      .filter(m => !m.evicted && !m.pinned);
  }

  async evictOldMessages() {
    const candidates = this.getEvictionCandidates();
    if (!candidates.length) return 0;

    const toEvict = candidates.slice(
      0,
      Math.max(0, candidates.length - MEMORY_BUFFER)
    );

    if (!toEvict.length) return 0;

    // Save full content to IndexedDB
    const fullMessages = toEvict.map(entry => ({
      ...entry,
      ...this.memoryCache.get(entry.messageId)
    }));

    await store()?.saveMessages(this.chatId, fullMessages);

    // Mark as evicted and free memory
    for (const entry of toEvict) {
      entry.evicted = true;
      this.memoryCache.delete(entry.messageId);
    }

    log()?.info(`Evicted ${toEvict.length} messages to IndexedDB`);
    this._notify('evict', toEvict);
    return toEvict.length;
  }

  // ─── Restore (when user scrolls up to evicted messages) ──────────────────

  async restoreMessages(startIndex, count = 10) {
    const slice = this.index.slice(startIndex, startIndex + count);
    const evicted = slice.filter(m => m.evicted);
    if (!evicted.length) return [];

    const stored = await store()?.getMessages(this.chatId) ?? [];
    const storedMap = new Map(stored.map(m => [m.messageId, m]));

    const restored = [];
    for (const entry of evicted) {
      const full = storedMap.get(entry.messageId);
      if (full) {
        entry.evicted = false;
        this.memoryCache.set(entry.messageId, {
          text: full.text,
          html: full.html,
          role: full.role,
          timestamp: full.timestamp
        });
        restored.push(entry);
      }
    }

    this._notify('restore', restored);
    return restored;
  }

  // ─── Pinning ──────────────────────────────────────────────────────────────

  pinMessage(messageId) {
    const entry = this.index.find(m => m.messageId === messageId);
    if (entry) {
      entry.pinned = true;
      this._notify('pin', entry);
    }
  }

  unpinMessage(messageId) {
    const entry = this.index.find(m => m.messageId === messageId);
    if (entry) {
      entry.pinned = false;
      this._notify('unpin', entry);
    }
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  getLiveWindow() {
    return this.index.slice(-LIVE_WINDOW);
  }

  getMessage(messageId) {
    return this.memoryCache.get(messageId);
  }

  getStats() {
    const evicted = this.index.filter(m => m.evicted).length;
    return {
      total: this.index.length,
      live: this.index.length - evicted,
      evicted,
      totalTokens: this.totalTokens,
      chatId: this.chatId
    };
  }

  // ─── Events ───────────────────────────────────────────────────────────────

  on(fn) { this._listeners.add(fn); }
  off(fn) { this._listeners.delete(fn); }

  _notify(type, data) {
    for (const fn of this._listeners) {
      try { fn(type, data); } catch {}
    }
  }
}

window.__chatflow_msgstore = new MessageStore();


})();
