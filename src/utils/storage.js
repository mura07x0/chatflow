(function() {

// src/utils/storage.js
// IndexedDB wrapper for storing evicted messages, bookmarks, prompts

const DB_NAME = 'ChatFlowDB';
const DB_VERSION = 1;

const STORES = {
  MESSAGES: 'messages',      // evicted messages per chat
  BOOKMARKS: 'bookmarks',    // bookmarked message IDs
  PROMPTS: 'prompts',        // saved prompt templates
  SETTINGS: 'settings'       // user preferences
};

class ChatFlowStorage {
  constructor() {
    this.db = null;
    this._ready = this._init();
  }

  async _init() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;

        // Messages store — keyed by [chatId, messageId]
        if (!db.objectStoreNames.contains(STORES.MESSAGES)) {
          const msgStore = db.createObjectStore(STORES.MESSAGES, {
            keyPath: ['chatId', 'messageId']
          });
          msgStore.createIndex('chatId', 'chatId', { unique: false });
          msgStore.createIndex('timestamp', 'timestamp', { unique: false });
        }

        // Bookmarks store
        if (!db.objectStoreNames.contains(STORES.BOOKMARKS)) {
          const bmStore = db.createObjectStore(STORES.BOOKMARKS, {
            keyPath: ['chatId', 'messageId']
          });
          bmStore.createIndex('chatId', 'chatId', { unique: false });
        }

        // Prompts store
        if (!db.objectStoreNames.contains(STORES.PROMPTS)) {
          const pStore = db.createObjectStore(STORES.PROMPTS, {
            keyPath: 'id',
            autoIncrement: true
          });
          pStore.createIndex('tag', 'tag', { unique: false });
        }

        // Settings store — simple key/value
        if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
          db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
        }
      };

      req.onsuccess = (e) => {
        this.db = e.target.result;
        window.__chatflow_logger?.info('IndexedDB ready');
        resolve(this.db);
      };

      req.onerror = (e) => {
        window.__chatflow_logger?.error('IndexedDB failed', e);
        reject(e);
      };
    });
  }

  async ready() {
    return this._ready;
  }

  // ─── Generic helpers ──────────────────────────────────────────────────────

  async _tx(storeName, mode, fn) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // ─── Messages ─────────────────────────────────────────────────────────────

  async saveMessage(chatId, message) {
    return this._tx(STORES.MESSAGES, 'readwrite', (store) =>
      store.put({ ...message, chatId })
    );
  }

  async saveMessages(chatId, messages) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORES.MESSAGES, 'readwrite');
      const store = tx.objectStore(STORES.MESSAGES);
      messages.forEach(msg => store.put({ ...msg, chatId }));
      tx.oncomplete = resolve;
      tx.onerror = reject;
    });
  }

  async getMessages(chatId) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORES.MESSAGES, 'readonly');
      const store = tx.objectStore(STORES.MESSAGES);
      const index = store.index('chatId');
      const req = index.getAll(chatId);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async getMessageCount(chatId) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORES.MESSAGES, 'readonly');
      const store = tx.objectStore(STORES.MESSAGES);
      const index = store.index('chatId');
      const req = index.count(chatId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // ─── Bookmarks ────────────────────────────────────────────────────────────

  async addBookmark(chatId, messageId, label = '') {
    return this._tx(STORES.BOOKMARKS, 'readwrite', (store) =>
      store.put({ chatId, messageId, label, createdAt: Date.now() })
    );
  }

  async removeBookmark(chatId, messageId) {
    return this._tx(STORES.BOOKMARKS, 'readwrite', (store) =>
      store.delete([chatId, messageId])
    );
  }

  async getBookmarks(chatId) {
    await this.ready();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORES.BOOKMARKS, 'readonly');
      const store = tx.objectStore(STORES.BOOKMARKS);
      const index = store.index('chatId');
      const req = index.getAll(chatId);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  // ─── Settings ─────────────────────────────────────────────────────────────

  async getSetting(key, defaultValue = null) {
    try {
      const result = await this._tx(STORES.SETTINGS, 'readonly', (store) =>
        store.get(key)
      );
      return result ? result.value : defaultValue;
    } catch {
      return defaultValue;
    }
  }

  async setSetting(key, value) {
    return this._tx(STORES.SETTINGS, 'readwrite', (store) =>
      store.put({ key, value })
    );
  }
}

window.__chatflow_storage = new ChatFlowStorage();


})();
