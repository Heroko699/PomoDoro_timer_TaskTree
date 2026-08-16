/**
 * Exercises the main-process logic (tasks, timer, persistence, the koffi bindings)
 * and asserts the behaviour that is easy to get wrong.
 *
 * Runs under plain Node with the `electron` module stubbed — see scripts/test/. That
 * keeps it fast and scriptable; Electron-specific behaviour (windowing, real toasts,
 * tray rendering) is verified by running the app, not here.
 *
 * Run with: npm test
 */
import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import * as vm from 'node:vm';

// Isolate from the real user data so a smoke run never touches live tasks.
const sandbox = path.join(os.tmpdir(), `pomo-smoke-${Date.now()}`);
fs.mkdirSync(sandbox, { recursive: true });
app.setPath('userData', sandbox);

const results = [];
let failed = 0;

function check(name, fn) {
  try {
    fn();
    results.push(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    results.push(`  FAIL  ${name}\n          ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

await app.whenReady();

const store = await import('../src/main/store.js');
const tasks = await import('../src/main/tasks.js');
const timer = await import('../src/main/timer.js');
const syncBridge = await import('../src/main/sync.js');
const zorder = await import('../src/main/zorder.js');
const { todayKey: sharedTodayKey } = await import('../src/shared/constants.js');
const { toSyncSnapshot } = await import('../src/shared/sync.js');
const {
  isAllowedNavigation,
  normalizeSettings,
  resolveDevServerUrl,
  sanitizeSetting,
} = await import('../src/shared/settings.js');

store.init();
tasks.validate();
const d = store.get();

/* ---------- task tree ---------- */

check('add builds a nested tree', () => {
  const parent = tasks.add({ title: 'Ship pomodoro v2' });
  const a = tasks.add({ title: 'build timer core', parentId: parent });
  const b = tasks.add({ title: 'wire up alerts', parentId: parent });
  const other = tasks.add({ title: 'Record demo' });
  assert(d.tasks.byId[parent].childIds.length === 2, 'parent should have 2 children');
  assert(d.tasks.byId[a].parentId === parent, 'child should point at parent');
  assert(d.tasks.rootIds.length === 2, 'two roots expected');
  globalThis.__ids = { parent, a, b, other };
});

check('flatten exposes visible subtasks and collapse hides them', () => {
  const { parent, a, b } = globalThis.__ids;
  const rows = tasks.flatten();
  const parentRow = rows.find((row) => row.id === parent);
  const childRows = rows.filter((row) => row.id === a || row.id === b);
  assert(parentRow?.hasChildren, 'parent row marks that it has subtasks');
  assert(childRows.length === 2, 'both subtasks are visible');
  assert(childRows.every((row) => row.depth === parentRow.depth + 1), 'subtasks have the next tree depth');
  tasks.toggleCollapsed(parent);
  assert(!tasks.flatten().some((row) => row.id === a || row.id === b), 'collapsed parent hides its subtasks');
  tasks.toggleCollapsed(parent);
});

check('rollups sum descendants', () => {
  const { parent, a, b } = globalThis.__ids;
  d.tasks.byId[a].ownPomodoros = 2;
  d.tasks.byId[b].ownPomodoros = 1;
  d.tasks.byId[parent].ownPomodoros = 1;
  const totals = tasks.computeRollups();
  eq(totals.get(parent).pomodoros, 4, 'parent rollup');
  eq(totals.get(a).pomodoros, 2, 'leaf rollup');
});

check('ancestor rule prevents double-counting', () => {
  const { parent, a, b } = globalThis.__ids;
  for (const id of [parent, a, b]) d.tasks.byId[id].ownPomodoros = 0;
  // Selecting BOTH a parent and its descendant must credit only the descendant,
  // otherwise the parent's rollup jumps by 2 for a single pomodoro.
  const credited = tasks.creditPomodoro([parent, a]);
  eq(credited, [a], 'only the descendant should be credited');
  eq(d.tasks.byId[parent].ownPomodoros, 0, 'ancestor must not be credited directly');
  eq(tasks.computeRollups().get(parent).pomodoros, 1, 'parent rollup after credit');
});

check('cascade complete, then selective revert', () => {
  const { parent, a, b } = globalThis.__ids;
  tasks.setDone(b, true, true); // user ticks this one themselves
  tasks.setDone(parent, true, true);
  assert(d.tasks.byId[a].done && d.tasks.byId[a].doneVia === 'parent', 'a completed via parent');
  assert(d.tasks.byId[b].doneVia === 'self', 'b stays self-completed');
  tasks.setDone(parent, false, true);
  assert(!d.tasks.byId[a].done, 'a reverts');
  assert(d.tasks.byId[b].done, 'b must survive the revert');
});

check('hiding completed parents keeps open descendants visible', () => {
  const parent = tasks.add({ title: 'Completed wrapper' });
  const child = tasks.add({ title: 'Still open', parentId: parent });
  tasks.setDone(parent, true, false);
  const visible = tasks.flatten({ hideCompleted: true });
  assert(!visible.some((node) => node.id === parent), 'completed parent should be hidden');
  assert(visible.some((node) => node.id === child), 'open child should remain visible');
});

check('task completion history records completed work', () => {
  const before = Object.values(d.stats.taskCompletionsByDay ?? {}).reduce((sum, count) => sum + count, 0);
  const task = tasks.add({ title: 'heatmap check' });
  tasks.setDone(task, true, false);
  const after = Object.values(d.stats.taskCompletionsByDay ?? {}).reduce((sum, count) => sum + count, 0);
  assert(after === before + 1, 'one completed task should add one heatmap event');
});

check('heatmap calendar uses exactly the current local month', () => {
  const rendererSource = fs.readFileSync(path.join(process.cwd(), 'src', 'renderer', 'app.js'), 'utf8');
  const helperStart = rendererSource.indexOf('function getCurrentMonthCalendar');
  const helperEnd = rendererSource.indexOf('\n}\n\nfunction renderHeatmap', helperStart) + 2;
  assert(helperStart >= 0 && helperEnd > helperStart, 'month calendar helper should be present');

  const helpers = vm.runInNewContext(
    `(() => { ${rendererSource.slice(helperStart, helperEnd)}; return { getCurrentMonthCalendar, getCurrentMonthHeatmapData }; })()`,
    { Date, todayKey: sharedTodayKey },
  );
  const startHistory = {
    [sharedTodayKey(new Date(2026, 1, 1, 12))]: 2,
    [sharedTodayKey(new Date(2026, 1, 2, 12))]: 99,
    [sharedTodayKey(new Date(2026, 0, 31, 12))]: 77,
  };
  const start = helpers.getCurrentMonthHeatmapData(startHistory, new Date(2026, 1, 1, 23, 59, 59));
  assert(start.days.length === 28, 'February 2026 should render 28 daily cells');
  assert(start.days[0].date.getFullYear() === 2026 && start.days[0].date.getMonth() === 1 && start.days[0].date.getDate() === 1, 'first cell should be the local first of the month');
  assert(start.days.at(-1).date.getDate() === 28, 'last cell should remain inside the current month');
  assert(start.total === 2 && start.max === 2, 'future and adjacent-month history must not affect totals or intensity');
  assert(start.days.slice(1).every((day) => day.isFuture && day.count === 0), 'future cells should stay empty at the start of the month');

  const endHistory = {
    [sharedTodayKey(new Date(2026, 1, 27, 12))]: 1,
    [sharedTodayKey(new Date(2026, 1, 28, 12))]: 3,
    [sharedTodayKey(new Date(2026, 2, 1, 12))]: 99,
  };
  const end = helpers.getCurrentMonthHeatmapData(endHistory, new Date(2026, 1, 28, 23, 59, 59));
  assert(end.days.length === 28 && end.days.at(-1).count === 3, 'month-end should include the local final day');
  assert(end.total === 4 && end.max === 3, 'month-end totals should ignore next-month history');
  assert(end.monthLabel === new Date(2026, 1, 1, 12).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }), 'month label should match the rendered local month');
  assert(!rendererSource.includes('function dayKey'), 'renderer should reuse the shared local day-key helper');
  assert(!/12\s*\*\s*7/.test(rendererSource), 'heatmap should not retain the twelve-week range');
  assert(rendererSource.includes("gridTemplateColumns = 'repeat(7"), 'month cells should use a seven-column calendar grid');
  assert(rendererSource.includes('calendar.days.entries()'), 'rendering should iterate the current month calendar');
});

check('indent / outdent respect the tree', () => {
  const { other } = globalThis.__ids;
  const before = d.tasks.rootIds.length;
  tasks.indent(other); // nest under the previous sibling
  assert(d.tasks.rootIds.length === before - 1, 'root count drops after indent');
  assert(d.tasks.byId[other].parentId !== null, 'now has a parent');
  tasks.outdent(other);
  assert(d.tasks.byId[other].parentId === null, 'back to root');
});

check('delete subtree preserves pomodoro history and supports undo', () => {
  const { parent, a } = globalThis.__ids;
  d.tasks.byId[a].ownPomodoros = 3;
  tasks.toggleSession(a);
  const before = d.stats.orphanedPomodoros;
  tasks.remove(parent);
  assert(!d.tasks.byId[parent] && !d.tasks.byId[a], 'subtree removed');
  assert(d.stats.orphanedPomodoros > before, 'orphaned pomodoros recorded');
  assert(!d.session.selectedTaskIds.includes(a), 'selection purged');
  tasks.undoDelete();
  assert(!!d.tasks.byId[a], 'undo restores the subtree');
  eq(d.stats.orphanedPomodoros, before, 'orphan count restored');
  assert(d.session.selectedTaskIds.includes(a), 'selection restored');
});

check('delete scrubs stale parent/root references and undo avoids duplicates', () => {
  const { parent } = globalThis.__ids;
  const child = tasks.add({ title: 'delete reference check', parentId: parent });

  // Simulate the duplicate/stale references that can be left by an interrupted
  // write or an older malformed data file.
  d.tasks.byId[parent].childIds.push(child);
  d.tasks.rootIds.push(child);
  tasks.remove(child);
  assert(!d.tasks.byId[parent].childIds.includes(child), 'deleted child must leave every parent list');
  assert(!d.tasks.rootIds.includes(child), 'deleted child must leave rootIds');

  tasks.undoDelete();
  assert(d.tasks.byId[parent].childIds.filter((id) => id === child).length === 1, 'undo restores one parent reference');
  assert(!d.tasks.rootIds.includes(child), 'undo must not re-root a child');

  const root = tasks.add({ title: 'delete root reference check' });
  d.tasks.rootIds.push(root);
  tasks.remove(root);
  assert(!d.tasks.rootIds.includes(root), 'deleted root must leave rootIds');
  tasks.undoDelete();
  assert(d.tasks.rootIds.filter((id) => id === root).length === 1, 'undo must not duplicate a root reference');
});

check('validate repairs a broken parent link', () => {
  const orphan = tasks.add({ title: 'orphan' });
  d.tasks.byId[orphan].parentId = 'does-not-exist';
  tasks.validate();
  assert(d.tasks.byId[orphan].parentId === null, 'orphan re-rooted');
  assert(d.tasks.rootIds.includes(orphan), 'orphan appears in rootIds');
});

check('validate caps hostile persisted task depth', () => {
  const ids = [];
  for (let index = 0; index < 80; index += 1) {
    const id = `deep_${index}`;
    ids.push(id);
    d.tasks.byId[id] = {
      ...tasks.makeNode(`Deep ${index}`, index ? ids[index - 1] : null),
      id,
      childIds: index === 79 ? [] : [`deep_${index + 1}`],
    };
  }
  d.tasks.rootIds.push(ids[0]);
  tasks.validate();
  assert(ids.every((id) => tasks.depthOf(id) < 5), 'persisted task depth should be capped');
  for (const id of ids) delete d.tasks.byId[id];
  d.tasks.rootIds = d.tasks.rootIds.filter((id) => !ids.includes(id));
  for (const node of Object.values(d.tasks.byId)) node.childIds = node.childIds.filter((id) => !ids.includes(id));
  tasks.validate();
});

/* ---------- timer ---------- */

check('timer uses an absolute end time, not accumulation', () => {
  timer.init({ onTick: () => {}, onComplete: () => {} });
  timer.start('focus');
  const st = store.get().timer;
  assert(st.endsAt > Date.now(), 'endsAt is in the future');
  const expected = st.plannedMs;
  const drift = Math.abs(st.endsAt - st.startedAt - expected);
  assert(drift < 50, `end time should match planned duration (drift ${drift}ms)`);
});

check('a running block with no end time is rebased, not stuck', () => {
  const st = store.get().timer;
  st.status = 'running';
  st.remainingMs = 90000;
  st.endsAt = null;
  timer.init({ onTick: () => {}, onComplete: () => {} });
  assert(st.endsAt !== null, 'endsAt rebased on init');
  assert(Math.abs(timer.snapshot().remainingMs - 90000) < 100, 'remaining preserved');
  timer.reset();
});

check('an elapsed persisted block completes once during timer init', () => {
  const state = store.get();
  const task = tasks.add({ title: 'restart completion check' });
  state.session.selectedTaskIds = [task];
  state.settings.autoAdvance = false;
  Object.assign(state.timer, {
    phase: 'focus',
    status: 'running',
    plannedMs: 60000,
    remainingMs: 0,
    endsAt: Date.now() - 1,
    startedAt: Date.now() - 60000,
  });

  let completions = 0;
  let payload = null;
  timer.init({ onTick: () => {}, onComplete: (value) => { completions += 1; payload = value; } });
  assert(completions === 1, 'init should emit one completion for an elapsed block');
  assert(payload?.finished === 'focus' && payload.autoAdvanced === false, 'completion payload should describe the finished block');
  assert(state.timer.status === 'done', 'non-auto-advance completion should await acknowledgement');
  assert(state.tasks.byId[task].ownPomodoros === 1, 'elapsed focus should credit its task once');

  timer.init({ onTick: () => {}, onComplete: () => { completions += 1; } });
  assert(completions === 1, 're-initializing a completed block must not credit it again');
  state.session.selectedTaskIds = [];
  timer.reset();
});

check('an elapsed persisted block preserves auto-advance on init', () => {
  const state = store.get();
  const task = tasks.add({ title: 'auto-advance restart check' });
  state.session.selectedTaskIds = [task];
  state.settings.autoAdvance = true;
  Object.assign(state.timer, {
    phase: 'focus',
    status: 'running',
    plannedMs: 60000,
    remainingMs: 0,
    endsAt: Date.now() - 1,
    startedAt: Date.now() - 60000,
  });

  let completions = 0;
  let payload = null;
  try {
    timer.init({ onTick: () => {}, onComplete: (value) => { completions += 1; payload = value; } });
    assert(completions === 1, 'auto-advance init should emit one completion');
    assert(payload?.autoAdvanced === true, 'auto-advance flag should be preserved');
    assert(state.timer.status === 'running' && state.timer.phase === 'short', 'the next phase should start immediately');
    assert(state.tasks.byId[task].ownPomodoros === 1, 'auto-advanced elapsed focus should credit once');

    timer.init({ onTick: () => {}, onComplete: () => { completions += 1; } });
    assert(completions === 1, 'auto-advanced block must not complete again on re-init');
  } finally {
    state.settings.autoAdvance = false;
    state.session.selectedTaskIds = [];
    timer.reset();
  }
});

check('sync payload preserves an absolute timer anchor', () => {
  const payload = toSyncSnapshot(
    {
      timer: {
        phase: 'focus',
        status: 'running',
        plannedMs: 1500000,
        remainingMs: 900000,
        endsAt: 1786000000000,
        startedAt: 1785999100000,
        sessionSeq: 7,
        nextPhase: null,
      },
      session: { items: [{ id: 't_1', title: 'Write sync tests', done: false }] },
    },
    1785999100123,
  );
  eq(payload.protocolVersion, 1, 'sync protocol version');
  eq(payload.serverTime, 1785999100123, 'server timestamp');
  eq(payload.timer.endsAt, 1786000000000, 'absolute end timestamp');
  eq(payload.task.title, 'Write sync tests', 'current task travels with the timer');
  const idle = toSyncSnapshot({ timer: { endsAt: null, startedAt: null }, session: { items: [] } });
  eq(idle.timer.endsAt, null, 'idle end timestamp stays null');
  eq(idle.timer.startedAt, null, 'idle start timestamp stays null');
});

/* ---------- renderer-facing guards ---------- */

check('settings writes are typed, allowlisted, and clamped', () => {
  eq(sanitizeSetting('focusMinutes', 9999), 120, 'focus duration clamps to the ceiling');
  eq(sanitizeSetting('longBreakEvery', 0), 1, 'long-break cadence clamps to the floor');
  eq(sanitizeSetting('volume', 5), 1, 'volume clamps into 0..1');
  eq(sanitizeSetting('syncPort', 80), 1024, 'sync port stays outside the privileged range');
  eq(sanitizeSetting('theme', 'untrusted-theme'), 'cozy', 'invalid themes fall back safely');
  eq(sanitizeSetting('__proto__', 'x'), undefined, 'prototype keys are rejected');
  eq(sanitizeSetting('nonexistent', 1), undefined, 'unknown keys are rejected');
  const normalized = normalizeSettings({ focusMinutes: Infinity, soundEnabled: 'yes' });
  eq(normalized.focusMinutes, 25, 'non-finite persisted duration falls back');
  eq(normalized.soundEnabled, true, 'invalid persisted boolean falls back');
});

check('dev server and navigation stay on trusted local content', () => {
  const dev = resolveDevServerUrl('http://localhost:5173');
  assert(dev === 'http://localhost:5173/', 'documented loopback dev URL should resolve');
  eq(resolveDevServerUrl('https://evil.example'), null, 'remote dev URL is rejected');
  eq(resolveDevServerUrl('file:///C:/temp/index.html'), null, 'file dev URL is rejected');
  assert(isAllowedNavigation('http://localhost:5173/tasks', dev), 'same dev origin may navigate');
  assert(!isAllowedNavigation('http://127.0.0.1:5173/tasks', dev), 'different dev origin is blocked');
  const packaged = 'file:///D:/pomodoro-widget/dist/renderer/index.html';
  assert(isAllowedNavigation(packaged, null, packaged), 'exact packaged entry may load');
  assert(!isAllowedNavigation('file:///D:/temp/untrusted.html', null, packaged), 'other local files are blocked');
});

check('pause and resume preserve remaining time', async () => {
  timer.pause();
  const remaining = store.get().timer.remainingMs;
  const snapA = timer.snapshot().remainingMs;
  eq(snapA, remaining, 'paused snapshot matches stored remaining');
  timer.resume();
  const after = timer.snapshot().remainingMs;
  assert(Math.abs(after - remaining) < 50, 'resume restores the same remaining time');
});

check('reset returns to a full idle block', () => {
  timer.reset();
  const st = store.get().timer;
  eq(st.status, 'idle', 'status');
  eq(st.remainingMs, st.plannedMs, 'remaining equals planned');
});

check('completing focus credits selection and advances the cycle', () => {
  const state = store.get();
  state.session.selectedTaskIds = [];
  const solo = tasks.add({ title: 'solo task' });
  tasks.toggleSession(solo);
  const cyclesBefore = state.timer.cycleCount;
  let completion = null;
  timer.init({ onTick: () => {}, onComplete: (p) => (completion = p) });
  timer.start('focus');
  state.timer.endsAt = Date.now() - 1; // force expiry
  timer.reconcile();
  assert(completion, 'onComplete fired');
  eq(completion.finished, 'focus', 'finished phase');
  eq(state.timer.cycleCount, cyclesBefore + 1, 'cycle advanced');
  eq(state.tasks.byId[solo].ownPomodoros, 1, 'pomodoro credited');
  eq(state.timer.status, 'done', 'awaiting acknowledgement');
});

check('skip never credits a pomodoro', () => {
  const state = store.get();
  const solo = state.session.selectedTaskIds[0];
  const before = state.tasks.byId[solo].ownPomodoros;
  timer.start('focus');
  timer.skip();
  eq(state.tasks.byId[solo].ownPomodoros, before, 'count unchanged after skip');
});

check('long break arrives after longBreakEvery focus blocks', () => {
  const state = store.get();
  state.settings.longBreakEvery = 4;
  state.timer.cycleCount = 4;
  state.timer.phase = 'focus';
  state.timer.status = 'done';
  eq(timer.snapshot().nextPhase, 'long', 'next phase after 4 cycles');
  state.timer.cycleCount = 3;
  eq(timer.snapshot().nextPhase, 'short', 'next phase mid-cycle');
});

/* ---------- persistence ---------- */

check('data survives a save/reload round trip', () => {
  const before = Object.keys(store.get().tasks.byId).length;
  store.flush();
  const raw = JSON.parse(fs.readFileSync(path.join(sandbox, 'pomodoro.json'), 'utf8'));
  eq(Object.keys(raw.tasks.byId).length, before, 'task count persisted');
  assert(raw.version === 1, 'version written');
});

check('malformed persisted primitives are normalized before startup', () => {
  const file = path.join(sandbox, 'pomodoro.json');
  const malformed = JSON.parse(fs.readFileSync(file, 'utf8'));
  malformed.settings.focusMinutes = null;
  malformed.settings.longBreakEvery = 999999;
  malformed.timer = { ...malformed.timer, status: 'running', plannedMs: 'nope', remainingMs: Infinity, endsAt: 'bad' };
  malformed.window.compactSize = { width: 'bad', height: -1 };
  fs.writeFileSync(file, JSON.stringify(malformed), 'utf8');
  store.init();
  const repaired = store.get();
  eq(repaired.settings.focusMinutes, 25, 'invalid duration falls back');
  eq(repaired.settings.longBreakEvery, 12, 'persisted cadence clamps');
  eq(repaired.timer.status, 'paused', 'running timer without a valid anchor becomes paused');
  eq(repaired.timer.endsAt, null, 'invalid timer anchor is cleared');
  assert(Number.isFinite(repaired.timer.plannedMs), 'planned duration is finite');
  assert(repaired.window.compactSize.width === 300 && repaired.window.compactSize.height === 120, 'window size is clamped');
});

check('rolling backup tracks the previous valid generation', () => {
  store.get().settings.focusMinutes = 30;
  store.flush();
  store.get().settings.focusMinutes = 31;
  store.flush();
  const backup = JSON.parse(fs.readFileSync(path.join(sandbox, 'pomodoro.bak.json'), 'utf8'));
  eq(backup.settings.focusMinutes, 30, 'backup should contain the immediately previous save');
});

check('corrupt data file is preserved, not lost', () => {
  fs.writeFileSync(path.join(sandbox, 'pomodoro.json'), '{ this is not json', 'utf8');
  store.init();
  const preserved = fs.readdirSync(sandbox).filter((f) => f.startsWith('pomodoro.corrupt-'));
  assert(preserved.length === 1, 'corrupt file preserved');
  assert(store.get().version === 1, 'app still starts with usable data');
});

await (async () => {
  const starting = syncBridge.start();
  const stopping = syncBridge.stop();
  await Promise.all([starting, stopping]);
  await new Promise((resolve) => setTimeout(resolve, 25));
  check('an immediate sync stop cancels a queued listener', () => {
    assert(!syncBridge.info().running, 'bridge must remain stopped after start/stop race');
  });
})();

/* ---------- tray ---------- */

const { trayCalls, Tray } = await import('electron');
const tray = await import('../src/main/tray.js');
const tooltipCalls = [];
Tray.prototype.setToolTip = function recordTooltip(text) {
  tooltipCalls.push(text);
};

check('tray renders an icon on create and on update', () => {
  tray.create({});
  assert(tray.getCurrentImage(), 'an icon exists after create');
  tray.update({ phase: 'focus', status: 'running', remainingMs: 14 * 60000 }, 'a task');
  assert(tray.getCurrentImage(), 'an icon exists after update');
});

check('tray refreshes session tooltip when the icon key is unchanged', () => {
  const timerState = { phase: 'focus', status: 'running', remainingMs: 13 * 60000 };
  tray.update(timerState, 'first task');
  const afterFirst = tooltipCalls.length;
  tray.update(timerState, 'second task');
  assert(tooltipCalls.length === afterFirst + 1, 'session changes should refresh the tooltip without repainting the icon');
  assert(tooltipCalls.at(-1).includes('second task'), 'tooltip should include the latest session summary');
});

// The end-of-block flash alternates the icon with a blank one. Passing a falsy image
// throws inside a timer callback, which is an uncaught exception that kills the main
// process — and it fired on every completed pomodoro.
await (async () => {
  const before = trayCalls.images.length;
  const errors = [];
  const onErr = (e) => errors.push(e);
  process.on('uncaughtException', onErr);
  try {
    tray.flash(120, 20);
    await new Promise((r) => setTimeout(r, 400));
  } catch (err) {
    errors.push(err);
  }
  process.off('uncaughtException', onErr);
  check('tray flash never clears the icon', () => {
    assert(trayCalls.images.length > before, 'flash actually cycled the icon');
    assert(errors.length === 0, `flash threw: ${errors[0]?.message}`);
    assert(
      trayCalls.images.every(Boolean),
      'every image handed to the tray must be non-null',
    );
  });
})();

/* ---------- native ---------- */

check('koffi loads user32 for always-on-bottom', () => {
  zorder.init(null); // no window: exercises the koffi load path only
  assert(zorder.isAvailable(), 'koffi/user32 unavailable — always-on-bottom would be dead');
});

console.log([`Smoke test: ${results.length - failed}/${results.length} passed`, '', ...results].join('\n'));
fs.rmSync(sandbox, { recursive: true, force: true });
app.exit(failed === 0 ? 0 : 1);
