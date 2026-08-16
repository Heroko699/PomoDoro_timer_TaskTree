// Shared settings validation. This module is intentionally dependency-free so
// the main process, renderer tests, and any future companion clients can use
// the same bounds and allowlist.
import { DEFAULT_SETTINGS, THEME } from './constants.js';

const THEMES = new Set(Object.values(THEME));
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

const NUMBER_RULES = Object.freeze({
  focusMinutes: [1, 120, true],
  shortBreakMinutes: [1, 120, true],
  longBreakMinutes: [1, 120, true],
  longBreakEvery: [1, 12, true],
  volume: [0, 1, false],
  // This is an internal nudge duration rather than a user-facing timer. Keep
  // it bounded so a corrupt or hostile IPC message cannot create a huge hold.
  alertBoostMs: [0, 60_000, true],
  syncPort: [1024, 65_535, true],
});

const BOOLEAN_KEYS = new Set([
  'autoAdvance',
  'soundEnabled',
  'notificationsEnabled',
  'syncEnabled',
  'alwaysOnBottom',
  'pauseOnSuspend',
  'cascadeComplete',
  'hideCompleted',
  'launchAtLogin',
]);

function cloneDefault(value) {
  if (Array.isArray(value)) return value.map(cloneDefault);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneDefault(item)]));
  }
  return value;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Sanitize one setting received from persisted data or IPC.
 *
 * Unknown keys return undefined (they are not part of the allowlist). Known
 * keys always return a value of the type represented by DEFAULT_SETTINGS,
 * falling back to that key's default when the supplied value is invalid.
 */
export function sanitizeSetting(key, value) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) return undefined;
  const fallback = DEFAULT_SETTINGS[key];

  if (key === 'theme') return typeof value === 'string' && THEMES.has(value) ? value : fallback;
  if (BOOLEAN_KEYS.has(key)) return typeof value === 'boolean' ? value : fallback;

  const rule = NUMBER_RULES[key];
  if (rule) {
    const number = finiteNumber(value);
    if (number === null) return fallback;
    const [minimum, maximum, integer] = rule;
    const bounded = Math.min(maximum, Math.max(minimum, number));
    return integer ? Math.round(bounded) : bounded;
  }

  // Keep this forward-compatible with newly introduced primitive settings
  // (for example, a future daily/summon preference) without accepting an
  // arbitrary key from IPC. Complex values are not accepted by default.
  if (typeof fallback === 'string') return typeof value === 'string' ? value : fallback;
  if (typeof fallback === 'number') return finiteNumber(value) ?? fallback;
  if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
  // Object-valued defaults are intentionally not accepted over IPC. Keep the
  // default object, rather than allowing prototype-bearing input through.
  return cloneDefault(fallback);
}

/** Return a complete, safe settings object suitable for persisted state. */
export function normalizeSettings(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const normalized = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    normalized[key] = sanitizeSetting(key, source[key]);
  }
  return normalized;
}

function asUrl(value) {
  if (value instanceof URL) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

function hostnameOf(url) {
  // URL.hostname includes brackets for IPv6 in some runtimes.
  return String(url.hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
}

/** Whether a URL uses a loopback hostname and a web protocol. */
export function isLoopbackUrl(value) {
  const url = asUrl(value);
  if (!url || !['http:', 'https:'].includes(url.protocol)) return false;
  if (url.username || url.password) return false;
  return LOOPBACK_HOSTS.has(hostnameOf(url));
}

/**
 * Resolve the optional Vite development URL. Packaged builds pass no value;
 * when a value is provided it must stay on loopback so a hostile environment
 * variable cannot make Electron load a remote page.
 */
export function resolveDevServerUrl(value) {
  const url = asUrl(value);
  if (!isLoopbackUrl(url)) return null;
  return url.toString();
}

/**
 * Check navigation targets against the app's local origins. `file:` is used
 * by packaged builds; development navigation must remain on the validated
 * loopback origin passed as `devUrl`.
 */
export function isAllowedNavigation(value, devUrl = null, packagedUrl = null) {
  const url = asUrl(value);
  if (!url || url.username || url.password) return false;
  if (url.protocol === 'file:') {
    const packaged = asUrl(packagedUrl);
    // Never treat arbitrary local files as application content. Main-process
    // callers should pass the exact packaged index URL they loaded.
    return !!packaged && packaged.protocol === 'file:' && !url.hostname && !packaged.hostname && url.href === packaged.href;
  }
  if (!isLoopbackUrl(url)) return false;
  const dev = asUrl(devUrl);
  return !!dev && isLoopbackUrl(dev) && url.origin === dev.origin;
}

// Descriptive aliases keep call sites readable while preserving one source of
// truth for security checks.
export const allowedNavigation = isAllowedNavigation;
export const isAllowedDevServerUrl = isLoopbackUrl;
