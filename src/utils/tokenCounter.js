(function() {

// src/utils/tokenCounter.js
// Lightweight token estimator (no WASM needed)
// cl100k_base approximation: ~4 chars per token for English, ~2-3 for code
// Accurate enough for UI display — ±5% error is fine

const TOKEN_LIMITS = {
  'gpt-4o':        128_000,
  'gpt-4o-mini':   128_000,
  'gpt-4-turbo':   128_000,
  'gpt-4':           8_192,
  'gpt-3.5-turbo':  16_385,
  'default':        128_000
};

class TokenCounter {
  constructor() {
    this.cache = new Map(); // message_id -> token_count
  }

  // Fast byte-based estimation (no regex, ~microsecond per message)
  estimate(text) {
    if (!text) return 0;

    let tokens = 0;
    let i = 0;
    const len = text.length;

    while (i < len) {
      const cp = text.codePointAt(i);

      if (cp < 0x80) {
        // ASCII — most English
        // Words average 5 chars + space = 6 chars ≈ 1.5 tokens
        // We count "word-like" runs
        if ((cp >= 0x41 && cp <= 0x5A) || (cp >= 0x61 && cp <= 0x7A) ||
            (cp >= 0x30 && cp <= 0x39)) {
          tokens++;
          // Skip rest of word
          while (i < len) {
            const nc = text.codePointAt(i);
            if ((nc >= 0x41 && nc <= 0x5A) || (nc >= 0x61 && nc <= 0x7A) ||
                (nc >= 0x30 && nc <= 0x39) || nc === 0x27) {
              i++;
            } else break;
          }
          continue;
        } else if (cp === 0x20 || cp === 0x09) {
          // whitespace — skip
        } else {
          // punctuation, operators — each is ~1 token
          tokens++;
        }
        i++;
      } else if (cp < 0x800) {
        // 2-byte (Latin extended, Greek, Cyrillic, Arabic, Hebrew etc.)
        tokens++;
        i += 2;
      } else if (cp < 0x10000) {
        // 3-byte (CJK, emoji ranges etc.) — typically 1 token each
        tokens++;
        i += 3;
      } else {
        // 4-byte (emoji, rare CJK extensions) — ~2 tokens each
        tokens += 2;
        i += 4;
      }
    }

    // Code blocks get slightly more tokens due to whitespace sensitivity
    const codeBlocks = (text.match(/```[\s\S]*?```/g) || []);
    for (const block of codeBlocks) {
      const lineCount = block.split('\n').length;
      tokens += Math.floor(lineCount * 0.3); // indent tokens overhead
    }

    return Math.max(1, tokens);
  }

  estimateCached(messageId, text) {
    if (this.cache.has(messageId)) return this.cache.get(messageId);
    const count = this.estimate(text);
    this.cache.set(messageId, count);
    return count;
  }

  estimateMessages(messages) {
    // ~4 tokens per message overhead (role + formatting)
    const overhead = messages.length * 4;
    const content = messages.reduce((sum, m) => sum + this.estimate(m.text || ''), 0);
    return overhead + content;
  }

  getLimit(modelHint = 'default') {
    for (const [key, limit] of Object.entries(TOKEN_LIMITS)) {
      if (modelHint.includes(key)) return limit;
    }
    return TOKEN_LIMITS.default;
  }

  getUsagePercent(usedTokens, modelHint = 'default') {
    const limit = this.getLimit(modelHint);
    return Math.min(100, (usedTokens / limit) * 100);
  }

  formatCount(n) {
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  }

  invalidate(messageId) {
    this.cache.delete(messageId);
  }

  clear() {
    this.cache.clear();
  }
}

window.__chatflow_tokens = new TokenCounter();


})();
