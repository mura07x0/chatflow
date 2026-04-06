(function() {

// src/utils/promptLibrary.js
// Prompt Library — CRUD for saved prompt templates with {{variable}} support

const log = () => window.__chatflow_logger;

const DEFAULT_PROMPTS = [
  {
    id: 'default-1',
    title: 'Fix this code',
    body: 'Fix the following code and explain what was wrong:\n\n```\n{{code}}\n```',
    tag: 'dev',
    slash: '/fix',
    createdAt: Date.now(),
    isDefault: true
  },
  {
    id: 'default-2',
    title: 'Explain simply',
    body: 'Explain the following in simple terms, as if I\'m new to this topic:\n\n{{text}}',
    tag: 'learning',
    slash: '/explain',
    createdAt: Date.now(),
    isDefault: true
  },
  {
    id: 'default-3',
    title: 'Refactor code',
    body: 'Refactor this code for readability and performance. Keep the same logic:\n\n```{{language}}\n{{code}}\n```',
    tag: 'dev',
    slash: '/refactor',
    createdAt: Date.now(),
    isDefault: true
  },
  {
    id: 'default-4',
    title: 'Summarize',
    body: 'Summarize the following text in {{length}} bullet points:\n\n{{text}}',
    tag: 'writing',
    slash: '/summarize',
    createdAt: Date.now(),
    isDefault: true
  },
  {
    id: 'default-5',
    title: 'Write tests',
    body: 'Write unit tests for the following code using {{framework}}:\n\n```\n{{code}}\n```',
    tag: 'dev',
    slash: '/tests',
    createdAt: Date.now(),
    isDefault: true
  },
  {
    id: 'default-6',
    title: 'Translate',
    body: 'Translate the following text to {{language}}. Preserve tone and formatting:\n\n{{text}}',
    tag: 'writing',
    slash: '/translate',
    createdAt: Date.now(),
    isDefault: true
  }
];

const STORAGE_KEY = 'chatflow_prompts';

class PromptLibrary {
  constructor() {
    this._prompts = null; // lazy load
    this._listeners = new Set();
  }

  // ─── Load ─────────────────────────────────────────────────────────────────

  async load() {
    if (this._prompts) return this._prompts;
    try {
      const raw = await window.__chatflow_storage?.getSetting(STORAGE_KEY);
      if (raw && Array.isArray(raw) && raw.length > 0) {
        this._prompts = raw;
      } else {
        this._prompts = [...DEFAULT_PROMPTS];
        await this._persist();
      }
    } catch {
      this._prompts = [...DEFAULT_PROMPTS];
    }
    log()?.info(`PromptLibrary: loaded ${this._prompts.length} prompts`);
    return this._prompts;
  }

  async getAll() {
    return this.load();
  }

  async getByTag(tag) {
    const all = await this.load();
    return all.filter(p => p.tag === tag);
  }

  async getBySlash(slash) {
    const all = await this.load();
    return all.find(p => p.slash === slash);
  }

  async search(query) {
    const all = await this.load();
    const q = query.toLowerCase();
    return all.filter(p =>
      p.title.toLowerCase().includes(q) ||
      p.body.toLowerCase().includes(q) ||
      p.tag?.toLowerCase().includes(q) ||
      p.slash?.toLowerCase().includes(q)
    );
  }

  // ─── CRUD ─────────────────────────────────────────────────────────────────

  async add(prompt) {
    await this.load();
    const entry = {
      ...prompt,
      id: `prompt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      isDefault: false
    };
    this._prompts.push(entry);
    await this._persist();
    this._notify('add', entry);
    return entry;
  }

  async update(id, changes) {
    await this.load();
    const idx = this._prompts.findIndex(p => p.id === id);
    if (idx === -1) return null;
    this._prompts[idx] = { ...this._prompts[idx], ...changes, updatedAt: Date.now() };
    await this._persist();
    this._notify('update', this._prompts[idx]);
    return this._prompts[idx];
  }

  async delete(id) {
    await this.load();
    const before = this._prompts.length;
    this._prompts = this._prompts.filter(p => p.id !== id);
    if (this._prompts.length < before) {
      await this._persist();
      this._notify('delete', { id });
    }
  }

  // ─── Fill template variables ──────────────────────────────────────────────

  fillTemplate(body, vars = {}) {
    return body.replace(/\{\{(\w+)\}\}/g, (match, key) => vars[key] ?? match);
  }

  extractVariables(body) {
    const matches = body.match(/\{\{(\w+)\}\}/g) || [];
    return [...new Set(matches.map(m => m.slice(2, -2)))];
  }

  // ─── All tags ─────────────────────────────────────────────────────────────

  async getTags() {
    const all = await this.load();
    return [...new Set(all.map(p => p.tag).filter(Boolean))];
  }

  // ─── Internal ─────────────────────────────────────────────────────────────

  async _persist() {
    await window.__chatflow_storage?.setSetting(STORAGE_KEY, this._prompts);
  }

  on(fn)  { this._listeners.add(fn); }
  off(fn) { this._listeners.delete(fn); }
  _notify(type, data) {
    for (const fn of this._listeners) {
      try { fn(type, data); } catch {}
    }
  }
}

window.__chatflow_prompts = new PromptLibrary();


})();
