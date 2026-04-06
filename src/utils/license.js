(function() {
// src/utils/license.js — Trial / Free / Pro gate with Lemon Squeezy license validation

const TRIAL_DAYS  = 3;
const DAILY_LIMIT = 10;

const LS_API = 'https://api.lemonsqueezy.com/v1/licenses';

const KEYS = {
  INSTALL_DATE:   'chatflow_install_date',
  LICENSE_KEY:    'chatflow_license_key',
  LICENSE_STATUS: 'chatflow_license_status',
  DAILY_USAGE:    'chatflow_daily_usage',
  INSTANCE_ID:    'chatflow_instance_id',
  LAST_VALIDATED: 'chatflow_last_validated',
};

function today() { return new Date().toISOString().slice(0,10); }

function lsGet(key) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch { return null; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch {}
}

// Cookie fallback — persists across extension reinstalls on ALL browsers
// (stored on the AI site's domain, not the extension)
function setCookie(name, value, days) {
  try {
    const d = new Date(); d.setTime(d.getTime() + days * 86400000);
    document.cookie = name + '=' + encodeURIComponent(value) + ';expires=' + d.toUTCString() + ';path=/;SameSite=Lax';
  } catch {}
}
function getCookie(name) {
  try {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  } catch { return null; }
}

// ── Lemon Squeezy API helpers ────────────────────────────────────────────────

async function lsActivate(licenseKey) {
  const instanceName = 'chatflow_' + Date.now();
  const resp = await fetch(LS_API + '/activate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ license_key: licenseKey, instance_name: instanceName }),
  });
  const data = await resp.json();
  // data.activated = true/false, data.instance.id, data.error, data.license_key.status
  if (data.activated || data.valid) {
    return { ok: true, instanceId: data.instance?.id, meta: data.meta, licenseKey: data.license_key };
  }
  return { ok: false, error: data.error || 'Activation failed. Check your key.' };
}

async function lsValidate(licenseKey, instanceId) {
  const body = { license_key: licenseKey };
  if (instanceId) body.instance_id = instanceId;
  const resp = await fetch(LS_API + '/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await resp.json();
  // data.valid = true/false, data.license_key.status
  return { valid: !!data.valid, status: data.license_key?.status, error: data.error };
}

async function lsDeactivate(licenseKey, instanceId) {
  const resp = await fetch(LS_API + '/deactivate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ license_key: licenseKey, instance_id: instanceId }),
  });
  const data = await resp.json();
  return { ok: data.deactivated || false };
}

// ── License Manager ──────────────────────────────────────────────────────────

class LicenseManager {
  constructor() {
    // Check all persistence layers for earliest install date
    const local = lsGet(KEYS.INSTALL_DATE);
    const cookie = getCookie('cf_inst') ? Number(getCookie('cf_inst')) : null;

    if (local && cookie) {
      // Use the earliest — can't cheat by clearing one layer
      const earliest = Math.min(local, cookie);
      lsSet(KEYS.INSTALL_DATE, earliest);
      setCookie('cf_inst', String(earliest), 3650);
    } else if (cookie && !local) {
      // Reinstalled but cookie survived — restore
      lsSet(KEYS.INSTALL_DATE, cookie);
    } else if (local && !cookie) {
      // Cookie was cleared — restore from localStorage
      setCookie('cf_inst', String(local), 3650);
    } else {
      // Brand new — set both
      const now = Date.now();
      lsSet(KEYS.INSTALL_DATE, now);
      setCookie('cf_inst', String(now), 3650);
    }

    // Also sync with chrome.storage.sync (survives reinstall when signed in)
    this._syncInstallDate();
  }

  async _syncInstallDate() {
    try {
      const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;
      const sync = await new Promise(r => ext.storage.sync.get([KEYS.INSTALL_DATE], d => r(d || {})));
      const local = lsGet(KEYS.INSTALL_DATE);

      if (sync[KEYS.INSTALL_DATE]) {
        // Use the earliest date across all layers
        const earliest = Math.min(sync[KEYS.INSTALL_DATE], local || Infinity);
        lsSet(KEYS.INSTALL_DATE, earliest);
        setCookie('cf_inst', String(earliest), 3650);
      } else if (local) {
        ext.storage.sync.set({ [KEYS.INSTALL_DATE]: local });
      }
    } catch {}
  }

  getTier() {
    if (lsGet(KEYS.LICENSE_STATUS) === 'pro') return 'pro';
    const installed = lsGet(KEYS.INSTALL_DATE) || Date.now();
    const days = (Date.now() - installed) / (1000 * 60 * 60 * 24);
    if (days < TRIAL_DAYS) return 'trial';
    return 'free';
  }

  isPro()   { return this.getTier() === 'pro';   }
  isTrial() { return this.getTier() === 'trial'; }
  isFree()  { return this.getTier() === 'free';  }

  canUseBoosted() {
    const t = this.getTier();
    if (t === 'pro' || t === 'trial') return true;
    return this.getDailyUsage() < DAILY_LIMIT;
  }

  getDailyUsage() {
    const u = lsGet(KEYS.DAILY_USAGE);
    return (u && u.date === today()) ? (u.count || 0) : 0;
  }

  getDailyRemaining() {
    return Math.max(0, DAILY_LIMIT - this.getDailyUsage());
  }

  consumeBoosted() {
    const t = this.getTier();
    if (t === 'pro' || t === 'trial') return true;
    const cur = this.getDailyUsage();
    if (cur >= DAILY_LIMIT) return false;
    lsSet(KEYS.DAILY_USAGE, { date: today(), count: cur + 1 });
    return true;
  }

  // Activate license via Lemon Squeezy API
  async activateLicense(key) {
    if (!key || key.trim().length < 8) return { ok: false, error: 'Please enter a valid licence key.' };
    const k = key.trim();

    try {
      const result = await lsActivate(k);
      if (!result.ok) return { ok: false, error: result.error };

      // Store license data
      lsSet(KEYS.LICENSE_KEY, k);
      lsSet(KEYS.LICENSE_STATUS, 'pro');
      lsSet(KEYS.INSTANCE_ID, result.instanceId);
      lsSet(KEYS.LAST_VALIDATED, Date.now());

      // Also persist to chrome.storage for background worker access
      try {
        const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;
        ext.storage.local.set({
          [KEYS.LICENSE_KEY]: k,
          [KEYS.LICENSE_STATUS]: 'pro',
          [KEYS.INSTANCE_ID]: result.instanceId,
          [KEYS.LAST_VALIDATED]: Date.now(),
        });
      } catch {}

      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'Network error — please check your connection and try again.' };
    }
  }

  // Validate existing license (called periodically)
  async validateLicense() {
    const key = lsGet(KEYS.LICENSE_KEY);
    const instanceId = lsGet(KEYS.INSTANCE_ID);
    if (!key) return { valid: false };

    try {
      const result = await lsValidate(key, instanceId);
      if (result.valid) {
        lsSet(KEYS.LAST_VALIDATED, Date.now());
        return { valid: true };
      }
      // License invalid/expired/disabled — revoke Pro
      this.revokeLicense();
      return { valid: false, reason: result.status || result.error };
    } catch {
      // Network error — don't revoke, use grace period (7 days since last validation)
      const lastValidated = lsGet(KEYS.LAST_VALIDATED) || 0;
      const daysSince = (Date.now() - lastValidated) / (1000 * 60 * 60 * 24);
      if (daysSince > 7) {
        this.revokeLicense();
        return { valid: false, reason: 'offline_expired' };
      }
      return { valid: true, offline: true };
    }
  }

  // Deactivate license (user-initiated)
  async deactivateLicense() {
    const key = lsGet(KEYS.LICENSE_KEY);
    const instanceId = lsGet(KEYS.INSTANCE_ID);
    if (key && instanceId) {
      try { await lsDeactivate(key, instanceId); } catch {}
    }
    this.revokeLicense();
  }

  // Remove Pro status locally
  revokeLicense() {
    lsRemove(KEYS.LICENSE_KEY);
    lsRemove(KEYS.LICENSE_STATUS);
    lsRemove(KEYS.INSTANCE_ID);
    lsRemove(KEYS.LAST_VALIDATED);
    try {
      const ext = (typeof browser !== 'undefined' && browser.runtime) ? browser : chrome;
      ext.storage.local.remove([KEYS.LICENSE_KEY, KEYS.LICENSE_STATUS, KEYS.INSTANCE_ID, KEYS.LAST_VALIDATED]);
    } catch {}
  }

  getStatus() {
    const tier = this.getTier();
    const installed = lsGet(KEYS.INSTALL_DATE) || Date.now();
    const daysSince  = (Date.now() - installed) / (1000 * 60 * 60 * 24);
    return {
      tier,
      trialDaysLeft:   Math.max(0, Math.ceil(TRIAL_DAYS - daysSince)),
      trialPct:        Math.max(5, Math.min(100, ((TRIAL_DAYS - daysSince) / TRIAL_DAYS) * 100)),
      daysSince,
      dailyUsage:      this.getDailyUsage(),
      dailyRemaining:  this.getDailyRemaining(),
      dailyLimit:      DAILY_LIMIT,
      canUseBoosted:   this.canUseBoosted(),
    };
  }
}

window.__chatflow_license = new LicenseManager();
})();
