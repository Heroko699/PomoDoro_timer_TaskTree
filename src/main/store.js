import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { COMPACT_SIZE, DEFAULT_DATA, EXPANDED_SIZE, PHASE, STATUS } from '../shared/constants.js';
import { normalizeSettings } from '../shared/settings.js';

let filePath = null;
let bakPath = null;
let tmpPath = null;
let data = null;
let saveTimer = null;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Deep-merge defaults under `value` so newly added settings keys appear automatically. */
function mergeDefaults(value, defaults) {
  if (!isPlainObject(defaults)) return value === undefined ? defaults : value;
  const out = isPlainObject(value) ? { ...value } : {};
  for (const [k, dv] of Object.entries(defaults)) {
    out[k] = isPlainObject(dv) ? mergeDefaults(out[k], dv) : out[k] === undefined ? dv : out[k];
  }
  return out;
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

/** Version chain. v1 is the base, so this is a no-op today — but it must exist from day one. */
function migrate(raw) {
  if (!isPlainObject(raw)) return clone(DEFAULT_DATA);
  switch (raw.version) {
    case undefined:
      raw.version = 1;
    // falls through
    case 1:
    default:
      return raw;
  }
}

function finiteNumber(value, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const bounded = Math.min(max, Math.max(min, number));
  return integer ? Math.round(bounded) : bounded;
}

function normalizeSize(value, fallback) {
  const source = isPlainObject(value) ? value : {};
  return {
    width: finiteNumber(source.width, fallback.width, { min: 240, max: 1600, integer: true }),
    height: finiteNumber(source.height, fallback.height, { min: 120, max: 1200, integer: true }),
  };
}

function normalizeBounds(value) {
  if (!isPlainObject(value)) return null;
  const keys = ['x', 'y', 'width', 'height'];
  if (keys.some((key) => !Number.isFinite(Number(value[key])))) return null;
  return Object.fromEntries(keys.map((key) => [key, Math.round(Number(value[key]))]));
}

function normalizeDayMap(value, fields) {
  const source = isPlainObject(value) ? value : {};
  const output = {};
  for (const [key, entry] of Object.entries(source)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    if (fields) {
      if (!isPlainObject(entry)) continue;
      output[key] = Object.fromEntries(
        fields.map((field) => [field, finiteNumber(entry[field], 0, { min: 0, integer: true })]),
      );
    } else {
      output[key] = finiteNumber(entry, 0, { min: 0, integer: true });
    }
  }
  return output;
}

/** Repair hostile or malformed persisted primitives before Electron consumes them. */
function normalizeData(value) {
  const next = mergeDefaults(migrate(value), DEFAULT_DATA);
  next.settings = normalizeSettings(next.settings);

  next.window = isPlainObject(next.window) ? next.window : clone(DEFAULT_DATA.window);
  next.window.mode = next.window.mode === 'expanded' ? 'expanded' : 'compact';
  next.window.compactSize = normalizeSize(next.window.compactSize, COMPACT_SIZE);
  next.window.expandedSize = normalizeSize(next.window.expandedSize, EXPANDED_SIZE);
  next.window.bounds = normalizeBounds(next.window.bounds);
  next.window.displayId =
    next.window.displayId != null && Number.isFinite(Number(next.window.displayId))
      ? Number(next.window.displayId)
      : null;

  const timer = isPlainObject(next.timer) ? next.timer : clone(DEFAULT_DATA.timer);
  timer.phase = Object.values(PHASE).includes(timer.phase) ? timer.phase : PHASE.FOCUS;
  timer.status = Object.values(STATUS).includes(timer.status) ? timer.status : STATUS.IDLE;
  const phaseMinutes =
    timer.phase === PHASE.SHORT
      ? next.settings.shortBreakMinutes
      : timer.phase === PHASE.LONG
        ? next.settings.longBreakMinutes
        : next.settings.focusMinutes;
  const defaultMs = phaseMinutes * 60_000;
  timer.plannedMs = finiteNumber(timer.plannedMs, defaultMs, { min: 1, max: 24 * 60 * 60 * 1000, integer: true });
  timer.remainingMs = finiteNumber(timer.remainingMs, timer.plannedMs, { min: 0, max: 24 * 60 * 60 * 1000, integer: true });
  timer.endsAt = timer.endsAt != null && Number.isFinite(Number(timer.endsAt)) ? Number(timer.endsAt) : null;
  timer.startedAt = timer.startedAt != null && Number.isFinite(Number(timer.startedAt)) ? Number(timer.startedAt) : null;
  timer.cycleCount = finiteNumber(timer.cycleCount, 0, { min: 0, max: 1_000_000, integer: true });
  timer.sessionSeq = finiteNumber(timer.sessionSeq, 0, { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
  if (timer.status === STATUS.RUNNING && timer.endsAt === null) timer.status = STATUS.PAUSED;
  next.timer = timer;

  next.stats = isPlainObject(next.stats) ? next.stats : clone(DEFAULT_DATA.stats);
  next.stats.byDay = normalizeDayMap(next.stats.byDay, ['focusMs', 'completed']);
  next.stats.taskCompletionsByDay = normalizeDayMap(next.stats.taskCompletionsByDay);
  next.stats.orphanedPomodoros = finiteNumber(next.stats.orphanedPomodoros, 0, {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    integer: true,
  });
  return next;
}

function readFileOrNull(p) {
  try {
    const text = fs.readFileSync(p, 'utf8');
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function init() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  filePath = path.join(dir, 'pomodoro.json');
  bakPath = path.join(dir, 'pomodoro.bak.json');
  tmpPath = path.join(dir, 'pomodoro.tmp.json');

  let raw = readFileOrNull(filePath);
  if (raw === null && fs.existsSync(filePath)) {
    // The file exists but did not parse. Preserve it rather than deleting it.
    const corrupt = path.join(dir, `pomodoro.corrupt-${Date.now()}.json`);
    try {
      fs.renameSync(filePath, corrupt);
      console.warn(`[store] unreadable data file preserved at ${corrupt}`);
    } catch (err) {
      console.warn('[store] could not preserve corrupt file:', err.message);
    }
    raw = readFileOrNull(bakPath);
  }

  data = normalizeData(raw ?? clone(DEFAULT_DATA));
  return data;
}

export function get() {
  return data;
}

/** Atomic write: tmp file, then rename over the target (atomic on NTFS, same volume). */
export function flush() {
  if (!data || !filePath) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    // Keep a rolling previous-generation backup rather than one stale copy per
    // process lifetime. The new payload is fully written before touching it.
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    if (fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, bakPath);
      } catch {
        /* a missing backup is not worth failing the save over */
      }
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.error('[store] save failed:', err.message);
  }
}

export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(flush, 400);
}
