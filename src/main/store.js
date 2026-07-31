import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { DEFAULT_DATA } from '../shared/constants.js';

let filePath = null;
let bakPath = null;
let tmpPath = null;
let data = null;
let saveTimer = null;
let bakWritten = false;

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

  data = mergeDefaults(migrate(raw ?? clone(DEFAULT_DATA)), DEFAULT_DATA);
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
    if (!bakWritten && fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, bakPath);
      } catch {
        /* a missing backup is not worth failing the save over */
      }
      bakWritten = true;
    }
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.error('[store] save failed:', err.message);
  }
}

export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(flush, 400);
}
