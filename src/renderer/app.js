import { render as renderTree, focusNode } from './tree.js';
import { todayKey } from '../shared/constants.js';

const $ = (sel) => document.querySelector(sel);
const send = (type, payload) => window.pomo.send(type, payload);

const PHASE_LABEL = { focus: 'Focus', short: 'Short break', long: 'Long break' };
const THEMES = new Set(['cozy', 'monochrome', 'bold']);
const DEFAULT_THEME = 'cozy';

function normalizeTheme(value) {
  return THEMES.has(value) ? value : DEFAULT_THEME;
}

const el = {
  body: document.body,
  tbLabel: $('#tb-label'),
  modeButton: $('#btn-mode'),
  phase: $('#phase-label'),
  pips: $('#pips'),
  clock: $('#clock'),
  primary: $('#btn-primary'),
  progress: $('#progress-fill'),
  chips: $('#session-chips'),
  tree: $('#tree'),
  heatmapGrid: $('#heatmap-grid'),
  heatmapHeading: $('#heatmap-heading'),
  heatmapTotal: $('#heatmap-total'),
  addInput: $('#add-input'),
  today: $('#today-count'),
  undo: $('#btn-undo'),
  zorderWarning: $('#zorder-warning'),
  syncDetails: $('#sync-details'),
  syncAddress: $('#sync-address'),
  syncMobileUrl: $('#sync-mobile-url'),
  syncToken: $('#sync-token'),
  syncPort: document.querySelector('[data-setting="syncPort"]'),
  syncStatus: $('#sync-status'),
};

let state = null;
let alertTimer = null;
let chime = null;
let timerCueTimer = null;
let timerCueToken = 0;
let focusEntryWhenExpanded = false;
let renderedTreeSignature = '';
const buttonFeedbackTimers = new WeakMap();

const TIMER_CUE_CLASSES = [
  'pomo-phase-change',
  'pomo-timer-start',
  'pomo-timer-pause',
  'pomo-timer-done',
  'pomo-timer-reset',
];

/*
 * The renderer already has the phase colours and alert pulse in styles.css. These
 * small rules keep the interaction cues close to the state transition code while
 * allowing this workstream to remain self-contained in app.js.
 */
function installChoreographyStyles() {
  if (document.getElementById('pomo-choreography-styles')) return;

  const style = document.createElement('style');
  style.id = 'pomo-choreography-styles';
  style.textContent = `
    @keyframes pomo-phase-label {
      0% { opacity: 0.55; transform: translateY(2px) scale(0.96); }
      55% { opacity: 1; transform: translateY(-1px) scale(1.04); }
      100% { opacity: 1; transform: none; }
    }

    @keyframes pomo-pip-sparkle {
      0%, 100% { opacity: 0.55; transform: scale(0.94); }
      50% { opacity: 1; transform: scale(1.18); }
    }

    @keyframes pomo-timer-start {
      0% { opacity: 0.7; transform: scale(0.97); }
      60% { opacity: 1; transform: scale(1.015); }
      100% { opacity: 1; transform: none; }
    }

    @keyframes pomo-timer-pause {
      0% { opacity: 0.75; transform: translateY(-1px); }
      100% { opacity: 1; transform: none; }
    }

    @keyframes pomo-timer-done {
      0% { opacity: 0.65; transform: scale(0.96); }
      55% { opacity: 1; transform: scale(1.035); }
      100% { opacity: 1; transform: none; }
    }

    @keyframes pomo-button-feedback {
      0% { transform: scale(1); }
      45% { transform: scale(0.94); }
      100% { transform: scale(1); }
    }

    body.pomo-phase-change #phase-label {
      animation: pomo-phase-label 680ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    body.pomo-phase-change #pips {
      animation: pomo-pip-sparkle 680ms ease-out;
    }

    body.pomo-timer-start #clock {
      animation: pomo-timer-start 560ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    body.pomo-timer-pause #clock {
      animation: pomo-timer-pause 420ms ease-out;
    }

    body.pomo-timer-done #clock {
      animation: pomo-timer-done 760ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    button.pomo-button-feedback {
      animation: pomo-button-feedback 360ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    @media (prefers-reduced-motion: reduce) {
      body.pomo-phase-change #phase-label,
      body.pomo-phase-change #pips,
      body.pomo-timer-start #clock,
      body.pomo-timer-pause #clock,
      body.pomo-timer-done #clock,
      button.pomo-button-feedback {
        animation: none;
      }

      button.pomo-button-feedback {
        outline: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
        outline-offset: 2px;
      }
    }
  `;
  document.head.append(style);
}

function triggerTimerCues(previous, current) {
  if (!previous || !current) return;

  const cues = [];
  const phaseChanged = previous.phase !== current.phase;
  const statusChanged = previous.status !== current.status;

  if (phaseChanged) cues.push('pomo-phase-change');
  if (statusChanged) {
    const statusCue = {
      running: 'pomo-timer-start',
      paused: 'pomo-timer-pause',
      done: 'pomo-timer-done',
      idle: 'pomo-timer-reset',
    }[current.status];
    if (statusCue) cues.push(statusCue);
  }
  // Auto-advance can move directly from one running phase to the next without a
  // visible status change, but it is still a fresh start from the user's point of view.
  if (phaseChanged && current.status === 'running' && !cues.includes('pomo-timer-start')) {
    cues.push('pomo-timer-start');
  }
  if (!cues.length) return;

  clearTimeout(timerCueTimer);
  for (const cue of TIMER_CUE_CLASSES) el.body.classList.remove(cue);
  delete el.body.dataset.timerCue;
  delete el.body.dataset.timerTransition;
  delete el.body.dataset.phaseChange;

  for (const cue of cues) el.body.classList.add(cue);
  el.body.dataset.timerCue = cues.join(' ');
  if (statusChanged) el.body.dataset.timerTransition = `${previous.status}-to-${current.status}`;
  if (phaseChanged) el.body.dataset.phaseChange = `${previous.phase}-to-${current.phase}`;

  const token = ++timerCueToken;
  timerCueTimer = setTimeout(() => {
    if (token !== timerCueToken) return;
    for (const cue of cues) el.body.classList.remove(cue);
    delete el.body.dataset.timerCue;
    delete el.body.dataset.timerTransition;
    delete el.body.dataset.phaseChange;
  }, 900);
}

function buttonFeedback(button, action) {
  if (!button) return;

  const previousTimer = buttonFeedbackTimers.get(button);
  if (previousTimer) clearTimeout(previousTimer);

  button.classList.remove('pomo-button-feedback');
  button.dataset.feedback = action;
  // Restart the short press animation even when the same button is clicked twice.
  void button.offsetWidth;
  button.classList.add('pomo-button-feedback');

  const timer = setTimeout(() => {
    button.classList.remove('pomo-button-feedback');
    if (button.dataset.feedback === action) delete button.dataset.feedback;
    buttonFeedbackTimers.delete(button);
  }, 420);
  buttonFeedbackTimers.set(button, timer);
}

function sendWithFeedback(button, type, payload, action = type.toLowerCase()) {
  buttonFeedback(button, action);
  send(type, payload);
}

installChoreographyStyles();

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
  el.body.dataset.status = t.status;
  el.phase.textContent = t.status === 'done' ? `${PHASE_LABEL[t.phase]} complete` : PHASE_LABEL[t.phase];
  el.clock.classList.toggle('done', t.status === 'done');
  el.clock.textContent = t.status === 'done' ? (t.nextPhase === 'focus' ? 'BACK TO WORK' : 'BREAK TIME') : clock(t.remainingMs);
  el.primary.textContent = primaryLabel(t);
  const pct = t.plannedMs > 0 ? (1 - t.remainingMs / t.plannedMs) * 100 : 0;
  el.progress.style.width = `${t.status === 'idle' ? 0 : Math.max(0, Math.min(100, pct))}%`;
  renderPips(t);
  el.tbLabel.textContent = state.mode === 'expanded' ? 'Pomodoro' : '';
}

function renderModeButton(mode) {
  if (!el.modeButton) return;
  const expanded = mode === 'expanded';
  const label = expanded ? 'Collapse task list' : 'Expand task list';
  el.modeButton.textContent = expanded ? '⌃' : '⌄';
  el.modeButton.title = label;
  el.modeButton.setAttribute('aria-label', label);
  el.modeButton.setAttribute('aria-expanded', String(expanded));
}

function renderSession() {
  const items = state.session.items;
  if (!items.length) {
    el.chips.textContent = '';
    el.chips.setAttribute('aria-label', 'No focus task selected. Open the task list to choose one.');
    return;
  }
  const first = items[0];
  const extra = items.length - 1;
  el.chips.textContent = `▸ ${first.title}${extra ? ` · +${extra} more` : ''}`;
  el.chips.title =
    items.map((i) => `${i.done ? '✓ ' : ''}${i.title}`).join('\n')
    + (items.length > 1 ? '\n\nEach selected task receives focus credit.' : '');
  el.chips.setAttribute(
    'aria-label',
    items.length === 1
      ? `Focus task: ${first.title}`
      : `${items.length} focus tasks selected. Each selected task receives focus credit.`,
  );
}

function renderSettings() {
  for (const input of document.querySelectorAll('[data-setting]')) {
    const key = input.dataset.setting;
    const value = key === 'theme' ? normalizeTheme(state.settings[key]) : state.settings[key];
    if (input.type === 'checkbox') input.checked = !!value;
    else if (document.activeElement !== input) input.value = value;
  }
  el.zorderWarning.hidden = state.zorderAvailable;
}

function renderSync() {
  if (!el.syncDetails) return;
  const info = state.sync ?? {};
  const enabled = !!info.enabled;
  el.syncDetails.hidden = !enabled;
  if (!enabled) return;

  const address = info.addresses?.[0] ?? `No LAN address found · port ${info.port ?? 49321}`;
  el.syncAddress.textContent = address;
  el.syncMobileUrl.textContent = address.startsWith('http') ? `${address}/mobile` : 'No LAN address found';
  el.syncToken.textContent = info.token || 'Unavailable';
  if (info.error) el.syncStatus.textContent = info.error;
  else if (info.running) el.syncStatus.textContent = 'Ready · enter these details in the phone companion.';
  else el.syncStatus.textContent = 'Starting the local bridge…';
}

function renderToday() {
  const { completed, focusMs } = state.today;
  const mins = Math.round(focusMs / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const time = h ? `${h}h ${m}m` : `${m}m`;
  el.today.textContent = `${completed} pomodoro${completed === 1 ? '' : 's'} · ${time} today`;
}

function getCurrentMonthCalendar(referenceDate = new Date()) {
  const year = referenceDate.getFullYear();
  const month = referenceDate.getMonth();
  const firstDate = new Date(year, month, 1, 12, 0, 0, 0);
  const dayCount = new Date(year, month + 1, 0, 12, 0, 0, 0).getDate();
  const days = Array.from({ length: dayCount }, (_, index) => new Date(year, month, index + 1, 12, 0, 0, 0));
  const monthLabel = firstDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return {
    days,
    firstWeekday: firstDate.getDay(),
    monthLabel,
    rows: Math.ceil((firstDate.getDay() + dayCount) / 7),
  };
}

function getCurrentMonthHeatmapData(history = {}, referenceDate = new Date()) {
  const calendar = getCurrentMonthCalendar(referenceDate);
  const today = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 12, 0, 0, 0);
  const source = history ?? {};
  const days = calendar.days.map((date) => {
    const isFuture = date.getTime() > today.getTime();
    const rawCount = Number(source[todayKey(date)]);
    const count = isFuture || !Number.isFinite(rawCount) ? 0 : Math.max(0, rawCount);
    return { date, count, isFuture };
  });
  let total = 0;
  let max = 0;

  for (const item of days) {
    total += item.count;
    max = Math.max(max, item.count);
  }

  return { ...calendar, days, max, todayKey: todayKey(today), total };
}

function renderHeatmap(history = {}, referenceDate = new Date()) {
  if (!el.heatmapGrid) return;

  const calendar = getCurrentMonthHeatmapData(history, referenceDate);

  el.heatmapGrid.replaceChildren();
  el.heatmapGrid.style.display = 'grid';
  el.heatmapGrid.style.gridTemplateColumns = 'repeat(7, minmax(0, 1fr))';
  el.heatmapGrid.style.gridTemplateRows = `repeat(${calendar.rows}, minmax(0, 1fr))`;
  el.heatmapGrid.style.gridAutoFlow = 'row';
  el.heatmapGrid.style.height = `${Math.max(48, calendar.rows * 12 + (calendar.rows - 1) * 3)}px`;
  el.heatmapGrid.setAttribute('aria-label', `Task completions for ${calendar.monthLabel}`);
  el.heatmapGrid.setAttribute('aria-rowcount', String(calendar.rows));
  el.heatmapGrid.setAttribute('aria-colcount', '7');

  for (const [index, item] of calendar.days.entries()) {
    const cell = document.createElement('i');
    const slot = calendar.firstWeekday + index;
    const level = item.count === 0 || calendar.max === 0 ? 0 : Math.min(4, Math.ceil((item.count / calendar.max) * 4));
    const label = `${item.count} task${item.count === 1 ? '' : 's'} completed on ${item.date.toLocaleDateString()}`;
    cell.className = 'heatmap-cell';
    cell.dataset.level = String(level);
    cell.dataset.date = todayKey(item.date);
    cell.style.gridColumn = String((slot % 7) + 1);
    cell.style.gridRow = String(Math.floor(slot / 7) + 1);
    cell.setAttribute('role', 'gridcell');
    cell.setAttribute('aria-rowindex', String(Math.floor(slot / 7) + 1));
    cell.setAttribute('aria-colindex', String((slot % 7) + 1));
    cell.setAttribute('aria-label', label);
    if (todayKey(item.date) === calendar.todayKey) cell.setAttribute('aria-current', 'date');
    cell.title = label;
    el.heatmapGrid.append(cell);
  }

  if (el.heatmapHeading) el.heatmapHeading.textContent = `Task heatmap · ${calendar.monthLabel}`;
  el.heatmapTotal.textContent = calendar.total ? `${calendar.total} completion${calendar.total === 1 ? '' : 's'} · ${calendar.monthLabel}` : `No completions this month · ${calendar.monthLabel}`;
}

function apply(next) {
  const previous = state;
  state = next;
  el.body.dataset.mode = state.mode;
  el.body.dataset.theme = normalizeTheme(state.settings.theme);
  renderModeButton(state.mode);
  renderTimer(state.timer);
  triggerTimerCues(previous?.timer, state.timer);
  renderSession();
  renderToday();
  renderSettings();
  renderSync();
  el.undo.hidden = !state.canUndo;
  if (state.mode === 'expanded') {
    // Timer snapshots arrive four times a second. Rebuilding an unchanged tree
    // on every tick would dismiss inline editors and churn keyboard focus.
    const treeSignature = JSON.stringify([state.tasks, state.session.selectedTaskIds]);
    if (treeSignature !== renderedTreeSignature) {
      renderTree(el.tree, state.tasks, state.session.selectedTaskIds, state.focusTaskId);
      renderedTreeSignature = treeSignature;
    }
    renderHeatmap(state.taskCompletionHistory);
    if (focusEntryWhenExpanded) {
      focusEntryWhenExpanded = false;
      showTab('tasks');
      el.addInput.focus();
    }
  }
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

$('#btn-primary').addEventListener('click', () => sendWithFeedback(el.primary, 'START', undefined, 'start'));
$('#btn-reset').addEventListener('click', () => sendWithFeedback($('#btn-reset'), 'RESET', undefined, 'reset'));
$('#btn-skip').addEventListener('click', () => sendWithFeedback($('#btn-skip'), 'SKIP', undefined, 'skip'));
$('#btn-hide').addEventListener('click', () => sendWithFeedback($('#btn-hide'), 'HIDE', undefined, 'hide'));
el.modeButton.addEventListener('click', () => {
  const next = state?.mode === 'expanded' ? 'compact' : 'expanded';
  sendWithFeedback(el.modeButton, 'SET_MODE', { mode: next }, 'mode');
});
el.chips.addEventListener('click', () => {
  if (state?.mode !== 'expanded') sendWithFeedback(el.chips, 'SET_MODE', { mode: 'expanded' }, 'open-tasks');
});

$('#btn-clear-session').addEventListener('click', () => sendWithFeedback($('#btn-clear-session'), 'SESSION_CLEAR', undefined, 'clear-session'));
el.undo.addEventListener('click', () => sendWithFeedback(el.undo, 'TASK_UNDO_DELETE', undefined, 'undo-delete'));
$('#btn-data-folder').addEventListener('click', () => sendWithFeedback($('#btn-data-folder'), 'OPEN_DATA_FOLDER', undefined, 'open-folder'));
$('#btn-test-sound').addEventListener('click', () => {
  buttonFeedback($('#btn-test-sound'), 'test-sound');
  playChime(state?.settings.volume);
});

$('#btn-copy-sync').addEventListener('click', async () => {
  const address = el.syncAddress?.textContent ?? '';
  const mobileUrl = el.syncMobileUrl?.textContent ?? '';
  const token = el.syncToken?.textContent ?? '';
  if (!address || !token || token === '—' || address.startsWith('No LAN')) return;
  try {
    await navigator.clipboard.writeText(`Mobile app: ${mobileUrl}\nAddress: ${address}\nToken: ${token}`);
    buttonFeedback($('#btn-copy-sync'), 'copied');
    el.syncStatus.textContent = 'Pairing details copied.';
  } catch {
    el.syncStatus.textContent = 'Copy was blocked; select the address and token manually.';
  }
});

$('#add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const title = el.addInput.value.trim();
  if (!title) return;
  el.addInput.value = '';
  send('TASK_ADD', { title });
});

const tabPanels = {
  tasks: $('#panel-tasks'),
  progress: $('#panel-progress'),
  settings: $('#panel-settings'),
};

function showTab(name) {
  if (!Object.prototype.hasOwnProperty.call(tabPanels, name)) return;
  for (const [key, panel] of Object.entries(tabPanels)) {
    if (panel) panel.hidden = key !== name;
  }
  for (const tab of document.querySelectorAll('#tabs [role="tab"]')) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
}

const tabs = [...document.querySelectorAll('#tabs [role="tab"]')];
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    buttonFeedback(tab, `tab-${tab.dataset.tab}`);
    showTab(tab.dataset.tab);
  });
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = tabs.indexOf(tab);
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (index + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length;
    const next = tabs[nextIndex];
    if (!next) return;
    showTab(next.dataset.tab);
    next.focus();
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

function shortcutTargetIsEditing(target) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable
    || !!target.closest('input, textarea, select, [contenteditable="true"]');
}

document.addEventListener('keydown', (event) => {
  if (event.repeat || !state || event.ctrlKey || event.metaKey || event.altKey) return;
  if (shortcutTargetIsEditing(event.target)) return;

  const key = event.key.toLowerCase();
  // Let focused controls keep their native Space/arrow behavior instead of
  // double-dispatching. Letter shortcuts remain available from controls.
  if ((event.code === 'Space' || event.key === ' ') && event.target instanceof HTMLElement && event.target.closest('button, [role="tab"]')) return;
  if (event.code === 'Space' || event.key === ' ') {
    event.preventDefault();
    sendWithFeedback(el.primary, 'START', undefined, 'start');
  } else if (key === 'r') {
    event.preventDefault();
    sendWithFeedback($('#btn-reset'), 'RESET', undefined, 'reset');
  } else if (key === 's') {
    event.preventDefault();
    sendWithFeedback($('#btn-skip'), 'SKIP', undefined, 'skip');
  } else if (key === 'e') {
    event.preventDefault();
    const next = state.mode === 'expanded' ? 'compact' : 'expanded';
    sendWithFeedback(el.modeButton, 'SET_MODE', { mode: next }, 'mode');
  } else if (event.key === '/') {
    event.preventDefault();
    if (state.mode !== 'expanded') {
      focusEntryWhenExpanded = true;
      send('SET_MODE', { mode: 'expanded' });
    }
    showTab('tasks');
    if (state.mode === 'expanded') el.addInput.focus();
  }
});

window.pomo.onState(apply);
window.pomo.onAlert(onAlert);

export { focusNode };
