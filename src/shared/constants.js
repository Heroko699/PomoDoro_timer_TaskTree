// Shared between main and renderer. Keep this dependency-free and ESM.

export const CH = {
  STATE: 'pomo:state',
  ALERT: 'pomo:alert',
  CMD: 'pomo:cmd',
  TRAY_ICON: 'pomo:tray-icon',
};

export const PHASE = {
  FOCUS: 'focus',
  SHORT: 'short',
  LONG: 'long',
};

export const STATUS = {
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  DONE: 'done', // finished, awaiting explicit acknowledgement
};

/** Stable renderer-facing identifiers for the selectable visual themes. */
export const THEME = {
  COZY: 'cozy',
  MONOCHROME: 'monochrome',
  BOLD: 'bold',
};

export const PHASE_LABEL = {
  [PHASE.FOCUS]: 'Focus',
  [PHASE.SHORT]: 'Short break',
  [PHASE.LONG]: 'Long break',
};

/** Minutes setting key for each phase. */
export const PHASE_MINUTES_KEY = {
  [PHASE.FOCUS]: 'focusMinutes',
  [PHASE.SHORT]: 'shortBreakMinutes',
  [PHASE.LONG]: 'longBreakMinutes',
};

export const DEFAULT_SETTINGS = {
  theme: THEME.COZY,
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakEvery: 4,
  autoAdvance: false, // reserved; deliberately not exposed in v1 UI
  soundEnabled: true,
  volume: 0.7,
  notificationsEnabled: true,
  syncEnabled: false,
  syncPort: 49321,
  alwaysOnBottom: true,
  alertBoostMs: 8000,
  pauseOnSuspend: false,
  cascadeComplete: true,
  hideCompleted: false,
  launchAtLogin: false,
};

export const COMPACT_SIZE = { width: 300, height: 148 };
export const EXPANDED_SIZE = { width: 380, height: 560 };

export const MAX_DEPTH = 5;

export const SYNC_DEFAULT_PORT = 49321;

/** Phase accent colours, shared by CSS and the tray rasteriser. */
export const PHASE_COLOR = {
  [PHASE.FOCUS]: [0xe5, 0x48, 0x4d],
  [PHASE.SHORT]: [0x30, 0xa4, 0x6c],
  [PHASE.LONG]: [0x00, 0x90, 0xff],
};

export const IDLE_COLOR = [0x6b, 0x6b, 0x76];

export const DEFAULT_DATA = {
  version: 1,
  settings: { ...DEFAULT_SETTINGS },
  window: {
    bounds: null,
    compactSize: { ...COMPACT_SIZE },
    expandedSize: { ...EXPANDED_SIZE },
    mode: 'compact',
    displayId: null,
  },
  timer: {
    phase: PHASE.FOCUS,
    status: STATUS.IDLE,
    plannedMs: DEFAULT_SETTINGS.focusMinutes * 60000,
    remainingMs: DEFAULT_SETTINGS.focusMinutes * 60000,
    endsAt: null,
    startedAt: null,
    cycleCount: 0,
    sessionSeq: 0,
  },
  session: {
    selectedTaskIds: [],
    startedAt: null,
  },
  tasks: {
    rootIds: [],
    byId: {},
  },
  stats: {
    byDay: {},
    taskCompletionsByDay: {},
    orphanedPomodoros: 0,
  },
  sync: {
    token: '',
  },
};

export function todayKey(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
