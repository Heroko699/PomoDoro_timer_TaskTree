const send = (type, payload) => window.pomo.send(type, payload);

let focusAfterRender = null;

/** Ask for a node's title input to receive focus once the next render lands. */
export function focusNode(id, caretAtEnd = true) {
  focusAfterRender = { id, caretAtEnd };
}

function badgeText(node) {
  const parts = [];
  if (node.hasChildren) {
    parts.push(`${node.ownPomodoros} (${node.totalPomodoros})`);
  } else if (node.totalPomodoros) {
    parts.push(String(node.totalPomodoros));
  }
  if (node.totalEstimate) parts.push(`/${node.totalEstimate}`);
  if (node.hasChildren && node.childCount) parts.push(`· ${node.childDone}/${node.childCount}`);
  return parts.join(' ');
}

function buildNode(node, selected) {
  const row = document.createElement('div');
  row.className = 'node';
  row.dataset.id = node.id;
  row.style.paddingLeft = `${node.depth * 22}px`;
  if (node.done) row.classList.add('done');
  if (selected.has(node.id)) row.classList.add('selected');
  row.setAttribute('role', 'treeitem');
  row.setAttribute('aria-level', String(node.depth + 1));

  const twist = document.createElement('button');
  twist.className = `twist${node.hasChildren ? '' : ' leaf'}`;
  twist.textContent = node.collapsed ? '▶' : '▼';
  twist.title = node.collapsed ? 'Expand' : 'Collapse';
  if (node.hasChildren) twist.addEventListener('click', () => send('TASK_TOGGLE_COLLAPSED', { id: node.id }));
  row.append(twist);

  const check = document.createElement('button');
  check.className = 'check';
  check.textContent = '✓';
  check.title = node.done ? 'Mark not done' : 'Mark done';
  check.setAttribute('aria-pressed', String(node.done));
  check.addEventListener('click', () => send('TASK_TOGGLE_DONE', { id: node.id, done: !node.done }));
  row.append(check);

  const title = document.createElement('input');
  title.className = 'title';
  title.value = node.title;
  title.maxLength = 200;
  title.spellcheck = false;
  title.addEventListener('change', () => send('TASK_RENAME', { id: node.id, title: title.value }));
  title.addEventListener('blur', () => {
    if (title.value !== node.title) send('TASK_RENAME', { id: node.id, title: title.value });
  });
  title.addEventListener('keydown', (e) => onTitleKey(e, node, title));
  row.append(title);

  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = badgeText(node);
  badge.title = 'Pomodoros: own (including subtasks)';
  row.append(badge);

  const sess = document.createElement('button');
  sess.className = `sess${selected.has(node.id) ? ' on' : ''}`;
  sess.title = selected.has(node.id) ? 'Remove from this session' : 'Add to this session';
  sess.setAttribute('aria-pressed', String(selected.has(node.id)));
  sess.addEventListener('click', () => send('SESSION_TOGGLE', { id: node.id }));
  row.append(sess);

  const del = document.createElement('button');
  del.className = 'del';
  del.textContent = '×';
  del.title = node.hasChildren ? 'Delete task and its subtasks' : 'Delete task';
  del.addEventListener('click', () => send('TASK_DELETE', { id: node.id }));
  row.append(del);

  return row;
}

function onTitleKey(e, node, input) {
  if (e.key === 'Tab') {
    e.preventDefault();
    if (input.value !== node.title) send('TASK_RENAME', { id: node.id, title: input.value });
    focusNode(node.id);
    send(e.shiftKey ? 'TASK_OUTDENT' : 'TASK_INDENT', { id: node.id });
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (input.value !== node.title) send('TASK_RENAME', { id: node.id, title: input.value });
    input.blur();
    return;
  }
  if (e.key === 'Escape') {
    input.value = node.title;
    input.blur();
    return;
  }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    focusNode(node.id);
    send('TASK_MOVE', { id: node.id, delta: e.key === 'ArrowUp' ? -1 : 1 });
  }
}

export function render(container, nodes, selectedIds) {
  // Preserve focus and caret across the full re-render that follows every state push.
  const active = document.activeElement;
  const activeId = active?.classList?.contains('title') ? active.closest('.node')?.dataset.id : null;
  const caret = activeId ? active.selectionStart : null;
  const scroll = container.scrollTop;

  const selected = new Set(selectedIds);
  container.replaceChildren();
  if (!nodes.length) {
    const empty = document.createElement('p');
    empty.id = 'tree-hint';
    empty.textContent = 'No tasks yet. Add one below, then click ◯ to put it in this session.';
    container.append(empty);
    return;
  }
  for (const node of nodes) container.append(buildNode(node, selected));

  container.scrollTop = scroll;
  const target = focusAfterRender?.id ?? activeId;
  if (target) {
    const input = container.querySelector(`.node[data-id="${target}"] .title`);
    if (input) {
      input.focus();
      const pos = focusAfterRender ? input.value.length : (caret ?? input.value.length);
      try {
        input.setSelectionRange(pos, pos);
      } catch {
        /* input may not support selection in some states */
      }
    }
  }
  focusAfterRender = null;
}
