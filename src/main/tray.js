/**
 * Tray icon with the remaining minutes rendered into it.
 *
 * Because the widget sits at the bottom of the z-order it is invisible while you
 * work, so the tray icon — not the window — is the thing that actually tells you how
 * much time is left. There is no canvas in the main process and nativeImage cannot
 * decode SVG, so the digits are rasterised by hand into a BGRA buffer.
 */
import { Menu, Tray, nativeImage } from 'electron';
import { PHASE, PHASE_COLOR, IDLE_COLOR, PHASE_LABEL, STATUS, formatClock } from '../shared/constants.js';

const SIZE = 32; // 2x representation of a 16px logical tray icon
const GLYPHS = {
  0: [0b111, 0b101, 0b101, 0b101, 0b111],
  1: [0b010, 0b110, 0b010, 0b010, 0b111],
  2: [0b111, 0b001, 0b111, 0b100, 0b111],
  3: [0b111, 0b001, 0b111, 0b001, 0b111],
  4: [0b101, 0b101, 0b111, 0b001, 0b001],
  5: [0b111, 0b100, 0b111, 0b001, 0b111],
  6: [0b111, 0b100, 0b111, 0b101, 0b111],
  7: [0b111, 0b001, 0b001, 0b001, 0b001],
  8: [0b111, 0b101, 0b111, 0b101, 0b111],
  9: [0b111, 0b101, 0b111, 0b001, 0b111],
};

const iconCache = new Map();
let tray = null;
let handlers = {};
let lastKey = null;
// Electron's Tray has no getImage(), so the current icon has to be tracked here.
let currentImage = null;

function put(buf, x, y, [r, g, b], a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  buf[i] = b;
  buf[i + 1] = g;
  buf[i + 2] = r;
  buf[i + 3] = a;
}

function drawGlyph(buf, digit, ox, oy, scale, color) {
  const rows = GLYPHS[digit];
  if (!rows) return;
  for (let ry = 0; ry < 5; ry += 1) {
    for (let rx = 0; rx < 3; rx += 1) {
      if (!(rows[ry] & (1 << (2 - rx)))) continue;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          put(buf, ox + rx * scale + sx, oy + ry * scale + sy, color);
        }
      }
    }
  }
}

function renderIcon({ phase, status, minutes }) {
  const buf = Buffer.alloc(SIZE * SIZE * 4);
  const bg = status === STATUS.IDLE || status === STATUS.PAUSED ? IDLE_COLOR : PHASE_COLOR[phase] ?? IDLE_COLOR;
  const inset = 1;
  const radius = 6;
  for (let y = inset; y < SIZE - inset; y += 1) {
    for (let x = inset; x < SIZE - inset; x += 1) {
      // Crude rounded corners: at 16px on screen the lack of anti-aliasing is invisible.
      const dx = Math.min(x - inset, SIZE - 1 - inset - x);
      const dy = Math.min(y - inset, SIZE - 1 - inset - y);
      if (dx < radius && dy < radius) {
        const ddx = radius - dx;
        const ddy = radius - dy;
        if (ddx * ddx + ddy * ddy > radius * radius) continue;
      }
      put(buf, x, y, bg);
    }
  }

  const white = [0xff, 0xff, 0xff];
  const text = String(Math.max(0, Math.min(99, minutes)));
  const scale = 3;
  const gw = 3 * scale;
  const gap = 2;
  const totalW = text.length * gw + (text.length - 1) * gap;
  let ox = Math.round((SIZE - totalW) / 2);
  const oy = Math.round((SIZE - 5 * scale) / 2);
  for (const ch of text) {
    drawGlyph(buf, Number(ch), ox, oy, scale, white);
    ox += gw + gap;
  }

  if (status === STATUS.PAUSED) {
    // Two pause bars in the bottom-right corner.
    for (let y = SIZE - 9; y < SIZE - 3; y += 1) {
      for (const x of [SIZE - 9, SIZE - 8, SIZE - 6, SIZE - 5]) put(buf, x, y, white);
    }
  }

  return nativeImage.createFromBitmap(buf, { width: SIZE, height: SIZE, scaleFactor: 2 });
}

function iconFor(key, spec) {
  let img = iconCache.get(key);
  if (!img) {
    img = renderIcon(spec);
    iconCache.set(key, img);
  }
  return img;
}

export function create(h) {
  handlers = h;
  currentImage = renderIcon({ phase: PHASE.FOCUS, status: STATUS.IDLE, minutes: 25 });
  tray = new Tray(currentImage);
  tray.setToolTip('Pomodoro Widget');
  tray.on('click', () => handlers.onShow?.());
  return tray;
}

/** Called every tick but early-returns unless (phase, status, minutes) changed. */
export function update(state, sessionTitle) {
  if (!tray) return;
  const minutes = Math.ceil(state.remainingMs / 60000);
  const key = `${state.phase}:${state.status}:${minutes}`;
  if (key === lastKey) return;
  lastKey = key;
  currentImage = iconFor(key, { phase: state.phase, status: state.status, minutes });
  tray.setImage(currentImage);
  const label = PHASE_LABEL[state.phase] ?? 'Focus';
  const status =
    state.status === STATUS.DONE
      ? 'complete'
      : state.status === STATUS.PAUSED
        ? `${formatClock(state.remainingMs)} left · paused`
        : state.status === STATUS.IDLE
          ? `${formatClock(state.remainingMs)} · not started`
          : `${formatClock(state.remainingMs)} left`;
  tray.setToolTip([`${label} · ${status}`, sessionTitle].filter(Boolean).join('\n'));
  rebuildMenu(state);
}

function rebuildMenu(state) {
  if (!tray) return;
  const running = state.status === STATUS.RUNNING;
  const done = state.status === STATUS.DONE;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: done ? 'Start next block' : running ? 'Pause' : state.status === STATUS.PAUSED ? 'Resume' : 'Start focus',
        click: () => handlers.onToggle?.(),
      },
      { label: 'Skip', click: () => handlers.onSkip?.() },
      { label: 'Reset', click: () => handlers.onReset?.() },
      { type: 'separator' },
      { label: 'Show widget', click: () => handlers.onShow?.() },
      { type: 'separator' },
      { label: 'Quit', click: () => handlers.onQuit?.() },
    ]),
  );
}

/** Brief attention flash — the widget has no taskbar button to flash instead. */
export function flash(durationMs = 5000, intervalMs = 500) {
  if (!tray || !currentImage) return;
  const normal = currentImage;
  // A fully transparent icon of the same size, alternated with the real one.
  const blank = nativeImage.createFromBitmap(Buffer.alloc(SIZE * SIZE * 4), {
    width: SIZE,
    height: SIZE,
    scaleFactor: 2,
  });
  let on = false;
  const started = Date.now();
  const id = setInterval(() => {
    if (!tray || Date.now() - started > durationMs) {
      clearInterval(id);
      if (tray) tray.setImage(normal);
      lastKey = null; // force the next update() to repaint
      return;
    }
    on = !on;
    // Never pass a falsy image: Electron throws "Failed to load image from path ''"
    // and an uncaught throw here kills the main process.
    tray.setImage(on ? blank : normal);
  }, intervalMs);
  if (id.unref) id.unref();
}

/** Exposed for tests: the icon currently shown in the tray. */
export function getCurrentImage() {
  return currentImage;
}

/** Fallback for when a native toast cannot be delivered. Has no AUMID requirement. */
export function balloon({ title, content }) {
  try {
    tray?.displayBalloon({ title, content, iconType: 'info' });
  } catch (err) {
    console.warn('[tray] balloon failed:', err.message);
  }
}

export function destroy() {
  tray?.destroy();
  tray = null;
}
