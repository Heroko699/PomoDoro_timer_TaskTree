import { PHASE, STATUS, PHASE_MINUTES_KEY, todayKey } from '../shared/constants.js';
import { app } from 'electron';
import * as store from './store.js';
import * as tasks from './tasks.js';

const TICK_MS = 250;
const TAMPER_TOLERANCE_MS = 2000;
const LATE_THRESHOLD_MS = 5000;

let interval = null;
let monoEndsAt = null; // hrtime target, used ONLY to detect wall-clock tampering
let suspendedAt = null;
let listeners = { onTick: () => {}, onComplete: () => {} };

function t() {
  return store.get().timer;
}

function settings() {
  return store.get().settings;
}

function phaseMs(phase) {
  const minutes = Number(settings()[PHASE_MINUTES_KEY[phase]]) || 1;
  const unit = !app.isPackaged && process.env.POMO_FAST === '1' ? 1000 : 60000;
  return Math.max(1, minutes) * unit;
}

function nowMono() {
  return process.hrtime.bigint();
}

function setMonoTarget(ms) {
  monoEndsAt = nowMono() + BigInt(Math.round(ms)) * 1_000_000n;
}

function monoRemainingMs() {
  if (monoEndsAt === null) return null;
  return Number((monoEndsAt - nowMono()) / 1_000_000n);
}

export function init(handlers) {
  listeners = { ...listeners, ...handlers };
  const st = t();
  // A session that was running when the app closed is resumed from its absolute end
  // time. If it elapsed while the app was away, complete it here so the persisted
  // block is credited exactly once (and auto-advance/onComplete keep their normal
  // semantics) instead of stranding the user on a paused zero-second timer.
  if (st.status === STATUS.RUNNING) {
    if (!st.endsAt) {
      // Running with no end time cannot tick and would stick forever. Rebase from the
      // last known remaining time rather than stranding the user on a frozen clock.
      st.endsAt = Date.now() + Math.max(0, st.remainingMs);
    }
    const remaining = st.endsAt - Date.now();
    if (remaining <= 0) {
      complete({ credited: true });
    } else {
      setMonoTarget(remaining);
    }
  }
  ensureInterval();
}

function ensureInterval() {
  if (interval) return;
  interval = setInterval(tick, TICK_MS);
  if (interval.unref) interval.unref();
}

export function remainingMs() {
  const st = t();
  if (st.status === STATUS.RUNNING && st.endsAt) return Math.max(0, st.endsAt - Date.now());
  return Math.max(0, st.remainingMs);
}

export function snapshot() {
  const st = t();
  return {
    phase: st.phase,
    status: st.status,
    plannedMs: st.plannedMs,
    remainingMs: remainingMs(),
    endsAt: st.status === STATUS.RUNNING ? st.endsAt : null,
    startedAt: st.startedAt,
    sessionSeq: st.sessionSeq,
    cycleCount: st.cycleCount,
    longBreakEvery: settings().longBreakEvery,
    nextPhase: st.status === STATUS.DONE ? nextPhaseAfter(st.phase) : null,
  };
}

function nextPhaseAfter(phase) {
  if (phase === PHASE.FOCUS) {
    const every = Math.max(1, Number(settings().longBreakEvery) || 4);
    return t().cycleCount > 0 && t().cycleCount % every === 0 ? PHASE.LONG : PHASE.SHORT;
  }
  return PHASE.FOCUS;
}

export function start(phase = t().phase) {
  const st = t();
  st.phase = phase;
  st.plannedMs = phaseMs(phase);
  st.remainingMs = st.plannedMs;
  st.startedAt = Date.now();
  st.endsAt = Date.now() + st.plannedMs;
  st.status = STATUS.RUNNING;
  st.sessionSeq += 1;
  setMonoTarget(st.plannedMs);
  ensureInterval();
  store.flush();
}

export function pause() {
  const st = t();
  if (st.status !== STATUS.RUNNING) return;
  st.remainingMs = remainingMs();
  st.endsAt = null;
  st.status = STATUS.PAUSED;
  monoEndsAt = null;
  store.save();
}

export function resume() {
  const st = t();
  if (st.status !== STATUS.PAUSED) return;
  st.endsAt = Date.now() + st.remainingMs;
  st.status = STATUS.RUNNING;
  setMonoTarget(st.remainingMs);
  ensureInterval();
  store.save();
}

export function toggle() {
  const st = t();
  if (st.status === STATUS.RUNNING) pause();
  else if (st.status === STATUS.PAUSED) resume();
  else if (st.status === STATUS.IDLE) start(st.phase);
  else if (st.status === STATUS.DONE) acknowledge();
}

export function reset() {
  const st = t();
  st.plannedMs = phaseMs(st.phase);
  st.remainingMs = st.plannedMs;
  st.endsAt = null;
  st.startedAt = null;
  st.status = STATUS.IDLE;
  monoEndsAt = null;
  store.save();
}

/** Skip the current block. Never credits a pomodoro. */
export function skip() {
  const st = t();
  if (st.status === STATUS.DONE) {
    acknowledge();
    return;
  }
  complete({ credited: false });
}

/** Explicit acknowledgement of a finished block: begin the phase that follows. */
export function acknowledge() {
  const st = t();
  if (st.status !== STATUS.DONE) return;
  start(nextPhaseAfter(st.phase));
}

/** Start a focus block directly, e.g. cutting a break short. */
export function startFocus() {
  start(PHASE.FOCUS);
}

function complete({ credited = true, late = false } = {}) {
  const state = store.get();
  const st = state.timer;
  const finished = st.phase;
  let creditedIds = [];

  if (finished === PHASE.FOCUS) {
    if (credited) {
      creditedIds = tasks.creditPomodoro(state.session.selectedTaskIds);
      st.cycleCount += 1;
      const key = todayKey();
      const day = (state.stats.byDay[key] ??= { focusMs: 0, completed: 0 });
      day.focusMs += st.plannedMs;
      day.completed += 1;
    }
  } else if (finished === PHASE.LONG) {
    st.cycleCount = 0;
  }

  const next = nextPhaseAfter(finished);
  st.status = STATUS.DONE;
  st.endsAt = null;
  st.remainingMs = phaseMs(next);
  monoEndsAt = null;
  store.flush();

  if (settings().autoAdvance) {
    start(next);
    listeners.onComplete({ finished, next, late, credited, creditedIds, autoAdvanced: true });
    return;
  }
  listeners.onComplete({ finished, next, late, credited, creditedIds, autoAdvanced: false });
}

function tick() {
  const st = t();
  if (st.status !== STATUS.RUNNING || !st.endsAt) return;

  // Guard against a wall-clock change (manual set, timezone, NTP jump) instantly
  // "completing" a session. The monotonic clock is the tiebreaker, except across a
  // suspend, where its relationship to wall time is legitimately broken.
  const wallRemaining = st.endsAt - Date.now();
  const mono = monoRemainingMs();
  if (mono !== null && suspendedAt === null && Math.abs(wallRemaining - mono) > TAMPER_TOLERANCE_MS) {
    st.endsAt = Date.now() + mono;
  }

  if (st.endsAt - Date.now() <= 0) {
    complete({ credited: true });
    return;
  }
  listeners.onTick(snapshot());
}

export function onSuspend() {
  suspendedAt = Date.now();
  if (settings().pauseOnSuspend) pause();
  store.flush();
}

/**
 * Called synchronously on resume rather than waiting for the next tick, so the UI and
 * tray are correct immediately. The common case (short sleep mid-session) needs no
 * special handling at all: the absolute end time already accounts for it.
 */
export function reconcile() {
  const st = t();
  const sleptPast = suspendedAt !== null;
  suspendedAt = null;
  if (st.status !== STATUS.RUNNING || !st.endsAt) {
    monoEndsAt = null;
    return;
  }
  const remaining = st.endsAt - Date.now();
  if (remaining <= 0) {
    complete({ credited: true, late: sleptPast && -remaining > LATE_THRESHOLD_MS });
    return;
  }
  setMonoTarget(remaining); // rebase: suspend broke the mono/wall relationship
  listeners.onTick(snapshot());
}

/** Re-derive durations after a settings change, without disturbing a live block. */
export function applySettings() {
  const st = t();
  if (st.status === STATUS.IDLE) {
    st.plannedMs = phaseMs(st.phase);
    st.remainingMs = st.plannedMs;
  } else if (st.status === STATUS.DONE) {
    st.remainingMs = phaseMs(nextPhaseAfter(st.phase));
  }
}

export function dispose() {
  clearInterval(interval);
  interval = null;
}
