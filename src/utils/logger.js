(function() {

// src/utils/logger.js
// Structured logger — set CHATFLOW_DEBUG=true in localStorage to enable verbose logs

const LOG_PREFIX = '[ChatFlow]';

const levels = { debug: 0, info: 1, warn: 2, error: 3 };
const isDebug = () => localStorage.getItem('CHATFLOW_DEBUG') === 'true';

const Logger = {
  debug: (msg, ...args) => {
    if (isDebug()) console.debug(`${LOG_PREFIX} 🔍 ${msg}`, ...args);
  },
  info: (msg, ...args) => {
    console.info(`${LOG_PREFIX} ℹ ${msg}`, ...args);
  },
  warn: (msg, ...args) => {
    console.warn(`${LOG_PREFIX} ⚠ ${msg}`, ...args);
  },
  error: (msg, ...args) => {
    console.error(`${LOG_PREFIX} ✖ ${msg}`, ...args);
  },
  time: (label) => {
    if (isDebug()) console.time(`${LOG_PREFIX} ${label}`);
  },
  timeEnd: (label) => {
    if (isDebug()) console.timeEnd(`${LOG_PREFIX} ${label}`);
  }
};

window.__chatflow_logger = Logger;


})();
