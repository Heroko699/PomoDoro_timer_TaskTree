const $ = (selector) => document.querySelector(selector);

const el = {
  address: $('#address'),
  token: $('#token'),
  connectForm: $('#connect-form'),
  connectCard: $('#connect-card'),
  connectError: $('#connect-error'),
  timerCard: $('#timer-card'),
  connectionDot: $('#connection-dot'),
  connectionLabel: $('#connection-label'),
  phase: $('#phase-label'),
  clock: $('#clock'),
  task: $('#task-title'),
  status: $('#timer-status'),
  fill: $('#timer-fill'),
  sessionCount: $('#session-count'),
  disconnect: $('#disconnect'),
  forgetPairing: $('#forget-pairing'),
};

const PHASE_LABEL = { focus: 'Focus', short: 'Short break', long: 'Long break' };
const memory = {
  source: null,
  snapshot: null,
  offsetMs: 0,
  tick: null,
};

function cleanAddress(value) {
  const url = new URL(String(value).trim());
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Use an http or https desktop address.');
  return url.origin;
}

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function setConnection(connected, label = connected ? 'Connected' : 'Disconnected') {
  el.connectionDot.classList.toggle('connected', connected);
  el.connectionDot.setAttribute('aria-label', label);
  el.connectionLabel.textContent = label;
}

function render() {
  const snapshot = memory.snapshot;
  if (!snapshot) return;
  const timer = snapshot.timer;
  const now = Date.now() + memory.offsetMs;
  const remaining = timer.status === 'running' && timer.endsAt ? Math.max(0, timer.endsAt - now) : timer.remainingMs;
  const progress = timer.plannedMs > 0 ? Math.max(0, Math.min(100, (1 - remaining / timer.plannedMs) * 100)) : 0;

  el.phase.textContent = PHASE_LABEL[timer.phase] ?? 'Pomodoro';
  el.clock.textContent = formatClock(remaining);
  el.task.textContent = snapshot.task?.title || 'No task selected';
  el.status.textContent = timer.status === 'running' ? 'In progress' : timer.status === 'done' ? 'Block complete' : timer.status === 'paused' ? 'Paused' : 'Ready when you are';
  el.fill.style.width = `${progress}%`;
  const count = Number(snapshot.session?.selectedCount) || 0;
  el.sessionCount.textContent = `${count} task${count === 1 ? '' : 's'} in session`;
}

function showError(message) {
  el.connectError.hidden = !message;
  el.connectError.textContent = message || '';
}

async function fetchSnapshot(address, token) {
  const response = await fetch(`${address}/v1/snapshot`, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) throw new Error('That pairing token was rejected.');
  if (!response.ok) throw new Error(`Desktop bridge returned ${response.status}.`);
  return response.json();
}

function closeSource() {
  memory.source?.close();
  memory.source = null;
  if (memory.tick) clearInterval(memory.tick);
  memory.tick = null;
}

async function connect(event) {
  event.preventDefault();
  showError('');
  closeSource();
  let address;
  try {
    address = cleanAddress(el.address.value);
  } catch (error) {
    showError(error.message);
    return;
  }
  const token = el.token.value.trim();
  if (!token) {
    showError('Paste the pairing token from the desktop Settings panel.');
    return;
  }

  el.connectForm.querySelector('button').disabled = true;
  try {
    const snapshot = await fetchSnapshot(address, token);
    memory.snapshot = snapshot;
    memory.offsetMs = (Number(snapshot.serverTime) || Date.now()) - Date.now();
    localStorage.setItem('pomo-mobile-address', address);
    localStorage.setItem('pomo-mobile-token', token);
    el.connectCard.hidden = true;
    el.timerCard.hidden = false;
    setConnection(true);
    render();
    el.timerCard.focus();
    memory.source = new EventSource(`${address}/v1/events?token=${encodeURIComponent(token)}`);
    memory.source.addEventListener('snapshot', (message) => {
      try {
        const next = JSON.parse(message.data);
        memory.snapshot = next;
        memory.offsetMs = (Number(next.serverTime) || Date.now()) - Date.now();
        setConnection(true);
        render();
      } catch {
        setConnection(false, 'Bad update');
      }
    });
    memory.source.onerror = () => setConnection(false, 'Reconnecting…');
    memory.tick = setInterval(render, 250);
  } catch (error) {
    showError(error.message || 'Could not reach the desktop bridge.');
    setConnection(false);
  } finally {
    el.connectForm.querySelector('button').disabled = false;
  }
}

function disconnect() {
  closeSource();
  memory.snapshot = null;
  el.timerCard.hidden = true;
  el.connectCard.hidden = false;
  setConnection(false);
  el.address.focus();
}

function forgetPairing() {
  disconnect();
  localStorage.removeItem('pomo-mobile-address');
  localStorage.removeItem('pomo-mobile-token');
  el.address.value = location.origin !== 'null' ? location.origin : '';
  el.token.value = '';
  showError('Saved pairing details removed from this device.');
}

el.connectForm.addEventListener('submit', connect);
el.disconnect.addEventListener('click', disconnect);
el.forgetPairing.addEventListener('click', forgetPairing);

const savedAddress = localStorage.getItem('pomo-mobile-address') || (location.origin !== 'null' ? location.origin : '');
const savedToken = localStorage.getItem('pomo-mobile-token') || new URLSearchParams(location.search).get('token') || '';
el.address.value = savedAddress;
el.token.value = savedToken;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/mobile/sw.js').catch(() => {});
