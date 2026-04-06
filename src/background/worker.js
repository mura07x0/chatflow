// src/background/worker.js
// Background service worker.
// Handles file downloads triggered from content scripts —
// content scripts can't reliably call ext.downloads, so they
// send a message here and we do it instead.

// Cross-browser shim (Firefox uses browser.*, Chromium uses chrome.*)
const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;

self.addEventListener('install',  () => { console.log('[ChatFlow BG] installed'); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

// ── Periodic license validation ──────────────────────────────────────────────
const LICENSE_KEYS = {
  KEY:            'chatflow_license_key',
  STATUS:         'chatflow_license_status',
  INSTANCE_ID:    'chatflow_instance_id',
  LAST_VALIDATED: 'chatflow_last_validated',
};

async function validateLicensePeriodically() {
  try {
    const data = await ext.storage.local.get(Object.values(LICENSE_KEYS));
    const key = data[LICENSE_KEYS.KEY];
    const status = data[LICENSE_KEYS.STATUS];
    if (status !== 'pro' || !key) return;

    const lastCheck = data[LICENSE_KEYS.LAST_VALIDATED] || 0;
    const hoursSince = (Date.now() - lastCheck) / (1000 * 60 * 60);
    if (hoursSince < 24) return;

    const body = { license_key: key };
    if (data[LICENSE_KEYS.INSTANCE_ID]) body.instance_id = data[LICENSE_KEYS.INSTANCE_ID];

    const resp = await fetch('https://api.lemonsqueezy.com/v1/licenses/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await resp.json();

    if (result.valid) {
      await ext.storage.local.set({ [LICENSE_KEYS.LAST_VALIDATED]: Date.now() });
      console.log('[ChatFlow BG] License validated OK');
    } else {
      // Revoke — license is no longer valid
      await ext.storage.local.set({
        [LICENSE_KEYS.STATUS]: '',
        [LICENSE_KEYS.KEY]: '',
        [LICENSE_KEYS.INSTANCE_ID]: '',
        [LICENSE_KEYS.LAST_VALIDATED]: 0,
      });
      console.log('[ChatFlow BG] License revoked:', result.license_key?.status || result.error);
    }
  } catch (e) {
    // Network failure — allow 7-day offline grace
    const data = await ext.storage.local.get([LICENSE_KEYS.LAST_VALIDATED]);
    const lastCheck = data[LICENSE_KEYS.LAST_VALIDATED] || 0;
    const daysSince = (Date.now() - lastCheck) / (1000 * 60 * 60 * 24);
    if (daysSince > 7) {
      await ext.storage.local.set({
        [LICENSE_KEYS.STATUS]: '',
        [LICENSE_KEYS.KEY]: '',
        [LICENSE_KEYS.INSTANCE_ID]: '',
        [LICENSE_KEYS.LAST_VALIDATED]: 0,
      });
      console.log('[ChatFlow BG] License revoked — offline too long');
    }
  }
}

// Run validation when service worker starts and periodically via alarms
validateLicensePeriodically();

// Set up a periodic alarm (every 6 hours) to re-check
ext.alarms?.create('chatflow-license-check', { periodInMinutes: 360 });
ext.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === 'chatflow-license-check') validateLicensePeriodically();
});

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'DOWNLOAD_FILE') {
    const { dataUrl, filename } = msg.payload || {};
    if (!dataUrl || !filename) { sendResponse({ ok: false, error: 'missing payload' }); return; }

    ext.downloads.download(
      { url: dataUrl, filename: filename, saveAs: false },
      (downloadId) => {
        if (ext.runtime.lastError) {
          console.error('[ChatFlow BG] download error:', ext.runtime.lastError.message);
          sendResponse({ ok: false, error: ext.runtime.lastError.message });
        } else {
          console.log('[ChatFlow BG] download started, id:', downloadId);
          sendResponse({ ok: true, downloadId });
        }
      }
    );

    return true; // keep message channel open for async response
  }

  if (msg.type === 'GET_STATS') {
    sendResponse({ ok: true });
    return;
  }
});

// Context menu + trial persistence on install
ext.runtime.onInstalled.addListener(async () => {
  ext.contextMenus.create({
    id: 'chatflow-save-prompt',
    title: 'Save to ChatFlow Prompt Library',
    contexts: ['selection'],
    documentUrlPatterns: ['https://chatgpt.com/*', 'https://chat.openai.com/*', 'https://claude.ai/*', 'https://gemini.google.com/*', 'https://grok.com/*', 'https://x.com/*']
  });

  // ── Anti-reinstall trial abuse ───────────────────────────────────────────
  // Persist install date to ext.storage.sync (tied to Google account,
  // survives extension uninstall/reinstall). If a date already exists in sync,
  // the trial already started — copy it to local so it can't be reset.
  try {
    const sync = await ext.storage.sync.get(['chatflow_install_date']);
    const local = await ext.storage.local.get(['chatflow_install_date']);

    if (sync.chatflow_install_date) {
      // Trial already started before — restore it to local
      await ext.storage.local.set({ chatflow_install_date: sync.chatflow_install_date });
      console.log('[ChatFlow BG] Restored install date from sync:', new Date(sync.chatflow_install_date).toISOString());
    } else if (local.chatflow_install_date) {
      // First time syncing — push local date to sync
      await ext.storage.sync.set({ chatflow_install_date: local.chatflow_install_date });
    } else {
      // Brand new install — record now in both
      const now = Date.now();
      await ext.storage.local.set({ chatflow_install_date: now });
      await ext.storage.sync.set({ chatflow_install_date: now });
    }
  } catch (e) {
    console.warn('[ChatFlow BG] sync storage error:', e);
  }
});

ext.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'chatflow-save-prompt') {
    ext.tabs.sendMessage(tab.id, {
      type: 'SAVE_SELECTION_AS_PROMPT',
      payload: { text: info.selectionText }
    });
  }
});
