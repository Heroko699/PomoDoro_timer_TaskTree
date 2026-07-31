import { render as renderTree, focusNode } from './tree.js';

const $ = (sel) => document.querySelector(sel);
const send = (type, payload) => window.pomo.send(type, payload);

const PHASE_LABEL = { focus: 'Focus', short: 'Short break', long: 'Long break' };

const el = {
  body: document.body,
  tbLabel: $('#tb-label'),
  phase: $('#phase-label'),
  pips: $('#pips'),
  clock: $('#clock'),
  primary: $('#btn-primary'),
  progress: $('#progress-fill'),
  chips: $('#session-chips'),
  tree: $('#tree'),
  addInput: $('#add-input'),
  today: $('#today-count'),
  undo: $('#btn-undo'),
  zorderWarning: $('#zorder-warning'),
};

let state = null;
let alertTimer = null;
let chime = null;

function clock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function primaryLabel(t) {
  if (t.status === 'running') return 'Pause';
  if (t.status === 'paused') return 'Resume';
  if (t.status === 'done') {
    const mins = t.nextPhase === 'focus' ? state.settings.focusMinutes : t.nextPhase === 'long' ? state.settings.longBreakMinutes : state.settings.shortBreakMinutes;
    return t.nextPhase === 'focus' ? 'Start focus' : `Start ${mins} min break`;
  }
  return t.phase === 'focus' ? 'Start focus' : 'Start break';
}

function renderPips(t) {
  const every = Math.max(1, t.longBreakEvery || 4);
  const inCycle = t.cycleCount % every;
  // A full cycle reads as 0 remainder, but every dot should be lit, not none.
  const allDone = t.cycleCount > 0 && inCycle === 0;
  const completed = allDone ? every : inCycle;
  // The block currently under way is the next dot along. Marking it means the row
  // reflects the timer instead of sitting frozen for 25 minutes at a time.
  const active =
    t.phase === 'focus' && (t.status === 'running' || t.status === 'paused') && !allDone
      ? completed
      : -1;

  el.pips.replaceChildren();
  for (let i = 0; i < every; i += 1) {
    const pip = document.createElement('i');
    if (i < completed) pip.className = 'on';
    else if (i === active) pip.className = t.status === 'paused' ? 'now paused' : 'now';
    el.pips.append(pip);
  }
  el.pips.title =
    `${completed} of ${every} focus blocks done this cycle` +
    (active >= 0 ? ` · block ${active + 1} ${t.status}` : '') +
    ` · long break after ${every}`;
}

function renderTimer(t) {
  el.body.dataset.phase = t.phase;
  el.phase.textContent = t.status === 'done' ? `${PHASE_LABEL[t.phase]} complete` : PHASE_LABEL[t.phase];
  el.clock.classList.toggle('done', t.status === 'done');
  el.clock.textContent = t.status === 'done' ? (t.nextPhase === 'focus' ? 'BACK TO WORK' : 'BREAK TIME') : clock(t.remainingMs);
  el.primary.textContent = primaryLabel(t);
  const pct = t.plannedMs > 0 ? (1 - t.remainingMs / t.plannedMs) * 100 : 0;
  el.progress.style.width = `${t.status === 'idle' ? 0 : Math.max(0, Math.min(100, pct))}%`;
  renderPips(t);
  el.tbLabel.textContent = state.mode === 'expanded' ? 'Pomodoro' : '';
}

function renderSession() {
  const items = state.session.items;
  if (!items.length) {
    el.chips.textContent = '';
    return;
  }
  const first = items[0];
  const extra = items.length - 1;
  el.chips.textContent = `▸ ${first.title}${extra ? ` · +${extra} more` : ''}`;
  el.chips.title = items.map((i) => `${i.done ? '✓ ' : ''}${i.title}`).join('\n');
}

function renderSettings() {
  for (const input of document.querySelectorAll('[data-setting]')) {
    const key = input.dataset.setting;
    const value = state.settings[key];
    if (input.type === 'checkbox') input.checked = !!value;
    else if (document.activeElement !== input) input.value = value;
  }
  el.zorderWarning.hidden = state.zorderAvailable;
}

function renderToday() {
  const { completed, focusMs } = state.today;
  const mins = Math.round(focusMs / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const time = h ? `${h}h ${m}m` : `${m}m`;
  el.today.textContent = `${completed} pomodoro${completed === 1 ? '' : 's'} · ${time} today`;
}

function apply(next) {
  state = next;
  el.body.dataset.mode = state.mode;
  renderTimer(state.timer);
  renderSession();
  renderToday();
  renderSettings();
  el.undo.hidden = !state.canUndo;
  if (state.mode === 'expanded') renderTree(el.tree, state.tasks, state.session.selectedTaskIds);
}

/* ---------- alerts ---------- */

function playChime(volume) {
  if (!chime) {
    chime = new Audio('./chime.wav');
    chime.preload = 'auto';
  }
  chime.volume = Math.max(0, Math.min(1, volume ?? 0.7));
  chime.currentTime = 0;
  chime.play().catch((err) => {
    // Chromium blocks autoplay without a gesture; autoplayPolicy in the window
    // options is what normally prevents this, so a rejection is worth surfacing.
    console.warn('[alert] chime blocked:', err.message);
  });
}

function onAlert(payload) {
  el.body.dataset.alert = payload.kind;
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => delete el.body.dataset.alert, 30000);
  if (payload.sound) playChime(payload.volume);
}

/* ---------- wiring ---------- */

$('#btn-primary').addEventListener('click', () => send('START'));
$('#btn-reset').addEventListener('click', () => send('RESET'));
$('#btn-skip').addEventListener('click', () => send('SKIP'));
$('#btn-hide').addEventListener('click', () => send('HIDE'));
$('#btn-mode').addEventListener('click', () => {
  const next = state?.mode === 'expanded' ? 'compact' : 'expanded';
  $('#btn-mode').textContent = next === 'expanded' ? '⌄' : '⌃';
  send('SET_MODE', { mode: next });
});
el.chips.addEventListener('click', () => {
  if (state?.mode !== 'expanded') send('SET_MODE', { mode: 'expanded' });
});

$('#btn-clear-session').addEventListener('click', () => send('SESSION_CLEAR'));
el.undo.addEventListener('click', () => send('TASK_UNDO_DELETE'));
$('#btn-data-folder').addEventListener('click', () => send('OPEN_DATA_FOLDER'));
$('#btn-test-sound').addEventListener('click', () => playChime(state?.settings.volume));

$('#add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const title = el.addInput.value.trim();
  if (!title) return;
  el.addInput.value = '';
  send('TASK_ADD', { title });
});

for (const tab of document.querySelectorAll('#tabs button')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll('#tabs button')) other.classList.toggle('active', other === tab);
    $('#panel-tasks').hidden = tab.dataset.tab !== 'tasks';
    $('#panel-settings').hidden = tab.dataset.tab !== 'settings';
  });
}

for (const input of document.querySelectorAll('[data-setting]')) {
  const key = input.dataset.setting;
  const event = input.type === 'range' ? 'input' : 'change';
  input.addEventListener(event, () => {
    let value;
    if (input.type === 'checkbox') value = input.checked;
    else if (input.type === 'number') value = Math.max(Number(input.min || 1), Math.min(Number(input.max || 120), Number(input.value) || 1));
    else if (input.type === 'range') value = Number(input.value);
    else value = input.value;
    if (input.type === 'number') input.value = value;
    send('SETTINGS_SET', { key, value });
  });
}

window.pomo.onState(apply);
window.pomo.onAlert(onAlert);

export { focusNode };
