export const SYNC_PROTOCOL_VERSION = 1;

function finiteOrNull(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function safeText(value, fallback = '') {
  return typeof value === 'string' ? value.slice(0, 200) : fallback;
}

/**
 * Convert the desktop renderer snapshot into the small, stable contract consumed
 * by the phone companion. The absolute end timestamp is intentional: the phone
 * can render a countdown locally while the desktop app is asleep or backgrounded.
 */
export function toSyncSnapshot(snapshot, now = Date.now()) {
  const sourceTimer = snapshot?.timer ?? {};
  const items = Array.isArray(snapshot?.session?.items) ? snapshot.session.items : [];
  const current = items.find((item) => !item.done) ?? items[0] ?? null;

  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    type: 'pomodoro.timer',
    serverTime: finiteOrNull(now) ?? Date.now(),
    timer: {
      phase: safeText(sourceTimer.phase, 'focus'),
      status: safeText(sourceTimer.status, 'idle'),
      plannedMs: finiteOrNull(sourceTimer.plannedMs) ?? 0,
      remainingMs: finiteOrNull(sourceTimer.remainingMs) ?? 0,
      endsAt: finiteOrNull(sourceTimer.endsAt),
      startedAt: finiteOrNull(sourceTimer.startedAt),
      sessionSeq: finiteOrNull(sourceTimer.sessionSeq) ?? 0,
      nextPhase: sourceTimer.nextPhase ? safeText(sourceTimer.nextPhase) : null,
    },
    task: current
      ? {
          id: safeText(current.id),
          title: safeText(current.title, 'Focus'),
          done: !!current.done,
        }
      : null,
    session: {
      selectedCount: items.length,
      items: items.slice(0, 20).map((item) => ({
        id: safeText(item.id),
        title: safeText(item.title),
        done: !!item.done,
      })),
    },
  };
}
