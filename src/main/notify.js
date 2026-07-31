import { Notification } from 'electron';
import { PHASE, PHASE_LABEL, todayKey } from '../shared/constants.js';
import * as store from './store.js';

let deps = {};

export function init(d) {
  deps = d;
}

function nextLabel(next, minutes) {
  return next === PHASE.FOCUS ? `${minutes} minute focus block` : `${minutes} minute break`;
}

function minutesFor(phase) {
  const s = store.get().settings;
  if (phase === PHASE.FOCUS) return s.focusMinutes;
  if (phase === PHASE.LONG) return s.longBreakMinutes;
  return s.shortBreakMinutes;
}

/**
 * Fires all three alert channels together: raise the widget, pulse + chime in the
 * renderer, then the native toast. Raising first means the pulse is already visible
 * when it starts.
 */
export function sessionEnded({ finished, next, late, autoAdvanced }) {
  const settings = store.get().settings;
  const day = store.get().stats.byDay[todayKey()] ?? { completed: 0 };

  deps.raise?.({ focus: false, holdMs: settings.alertBoostMs });
  deps.sendAlert?.({
    kind: finished === PHASE.FOCUS ? 'focus-done' : 'break-done',
    finished,
    next,
    late,
    autoAdvanced,
    sound: settings.soundEnabled,
    volume: settings.volume,
  });
  deps.flashTray?.();

  if (!settings.notificationsEnabled) return;

  const title = finished === PHASE.FOCUS ? 'Focus complete' : `${PHASE_LABEL[finished]} over`;
  const parts = [];
  if (late) parts.push('Finished while your PC was asleep.');
  parts.push(autoAdvanced ? `Started your ${nextLabel(next, minutesFor(next))}.` : `Time for a ${nextLabel(next, minutesFor(next))}.`);
  if (finished === PHASE.FOCUS && day.completed) {
    parts.push(`${day.completed} pomodoro${day.completed === 1 ? '' : 's'} today.`);
  }

  try {
    if (!Notification.isSupported()) throw new Error('notifications unsupported');
    const n = new Notification({
      title,
      body: parts.join(' '),
      silent: true, // we play our own chime; silent avoids a double ding
      timeoutType: 'never',
    });
    n.on('click', () => deps.bringForward?.());
    n.show();
  } catch (err) {
    // Toasts need the AppUserModelId to resolve to a real shortcut, which typically
    // only holds in a packaged install. The balloon has no such requirement.
    console.warn('[notify] toast failed, falling back to tray balloon:', err.message);
    deps.balloon?.({ title, content: parts.join(' ') });
  }
}
