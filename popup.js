const $ = (id) => document.getElementById(id);
const W = 88, H = 50, GAP = 6;
const NAMES = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
let dragging = false;
let menuFor = null; // id của máy đang mở menu ⋯
let needShift = true; // phải giữ Shift mới qua cạnh
let drawn = ''; // trạng thái đang hiển thị, để không vẽ lại khi người dùng đang bấm

async function call(op, args = {}) {
  const r = await chrome.runtime.sendMessage({ to: 'bg', op, ...args });
  if (r?.error) throw new Error(r.error);
  return r?.result;
}
const act = (fn) => async () => {
  $('msg').textContent = '';
  try { await fn(); } catch (e) { $('msg').textContent = e.message; }
  drawn = '';
  await render();
};
const make = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
};

function slots() {
  const cx = ($('map').clientWidth - W) / 2, cy = ($('map').clientHeight - H) / 2;
  return {
    me: [cx, cy], left: [cx - W - GAP, cy], right: [cx + W + GAP, cy],
    top: [cx, cy - H - GAP], bottom: [cx, cy + H + GAP],
  };
}
const put = (n, [x, y]) => { n.style.left = `${x}px`; n.style.top = `${y}px`; };

function sideOf(node) {
  const s = slots();
  const dx = (node.offsetLeft - s.me[0]) / W, dy = (node.offsetTop - s.me[1]) / H;
  return Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
}

// Bốn ô đích có mũi tên, chỉ hiện trong lúc kéo; ô sắp thả vào được tô sáng.
const targets = Object.keys(NAMES).map((side) => make('div', { className: `slot arrow ${side}` }));
function aim(side) {
  const at = slots();
  $('map').classList.toggle('dragging', dragging || side != null);
  Object.keys(NAMES).forEach((name, i) => {
    put(targets[i], at[name]);
    targets[i].classList.toggle('hot', name === side);
  });
}

function enableDrag(node, peer, home) {
  node.onpointerdown = (e) => {
    if (!peer.online) return;
    node.setPointerCapture(e.pointerId);
    node.classList.add('drag');
    dragging = true;
    aim(peer.side);
    const ox = e.clientX - node.offsetLeft, oy = e.clientY - node.offsetTop;
    const keep = (v, max) => Math.max(0, Math.min(max, v));
    let moved = false; // chỉ bấm mà không kéo thì không đặt thiết bị
    node.onpointermove = (ev) => {
      moved ||= Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 4;
      if (!moved) return;
      put(node, [keep(ev.clientX - ox, $('map').clientWidth - W), keep(ev.clientY - oy, $('map').clientHeight - H)]);
      aim(sideOf(node));
    };
    node.onpointerup = node.onpointercancel = (ev) => {
      node.onpointermove = node.onpointerup = node.onpointercancel = null;
      node.classList.remove('drag');
      dragging = false;
      aim(null);
      if (ev.type === 'pointercancel' || !moved) return put(node, home);
      const side = sideOf(node);
      put(node, slots()[side]);
      if (side !== peer.side) act(() => call('place', { id: peer.id, side }))();
    };
  };
}

// Ký hiệu ⇧ ở chỗ hai thiết bị giáp nhau: qua cạnh này phải giữ Shift.
function shiftKey(a, b) {
  const n = make('div', { className: 'key', title: 'Hold Shift to cross', innerHTML: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.2 11 6.4H8.4v4H3.6v-4H1Z"/></svg>' });
  put(n, [(a[0] + b[0] + W) / 2 - 10, (a[1] + b[1] + H) / 2 - 10]);
  return n;
}

async function render() {
  if (dragging) return;
  const { me, allow, peers } = await call('state');
  if (dragging) return;
  for (const p of peers) {
    const node = document.querySelector(`[data-peer="${CSS.escape(p.id)}"]`);
    if (!node) continue;
    node.querySelector('small').textContent = statusOf(p);
  }
  const key = JSON.stringify([me, allow, menuFor, peers.map((p) => ({ ...p, rtt: 0 }))]);
  if (key === drawn) return;
  drawn = key;
  if (document.activeElement !== $('name')) $('name').value = me.name;
  $('allow').checked = allow;
  drawLook();

  const shown = peers.filter((p) => p.online || p.side);
  $('empty').hidden = peers.length > 0;
  $('list').hidden = !peers.length;
  $('map').hidden = $('hint').hidden = !shown.length;
  const s = slots();
  const monitor = (cls, name, label) => make('div', { className: `mon ${cls}`, title: `${label}: ${name}` },
    make('strong', { textContent: name }), make('span', { textContent: label }));
  const mine = monitor('me', me.name, 'This device');
  put(mine, s.me);
  let tray = 0;
  $('map').replaceChildren(...targets, mine, ...shown.map((p) => {
    const n = monitor(`peer${p.online ? '' : ' off'}`, p.name, !p.online ? 'Offline' : p.blocked ? 'Control off' : p.side ? 'Connected' : 'Drag to place');
    const home = p.side ? s[p.side] : [6 + 14 * tray, 6 + 8 * tray++];
    put(n, home);
    enableDrag(n, p, home);
    return n;
  }), ...(needShift ? shown.filter((p) => p.online && p.side).map((p) => shiftKey(s.me, s[p.side])) : []));
  $('hint').textContent = peers.some((p) => p.side)
    ? (needShift ? 'Hold Shift and push through that edge.' : 'Push through that edge. Shift skips it.')
    : 'Drag a device to the side it sits on.';
  const focus = document.activeElement?.dataset.key;
  $('list').replaceChildren(...peers.map(row));
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}

const statusOf = (p) => (!p.online ? 'Offline' : p.blocked ? 'Control off' : !p.side ? 'Available' : p.rtt == null ? 'Connected' : `Connected · ${p.rtt} ms`);

function button(key, props) {
  const b = make('button', props);
  b.dataset.key = key; // để giữ tiêu điểm bàn phím khi vẽ lại
  return b;
}

function row(p) {
  const open = p.online && menuFor === p.id;
  const line = make('div', { className: 'row' },
    make('div', { className: 'who' },
      make('b', { title: p.name, textContent: p.name }),
      make('small', { textContent: statusOf(p), title: p.online && p.blocked ? `“Allow control” is off on ${p.name}` : '' })));
  const n = make('div', { className: p.online && p.side && !p.blocked ? 'on' : '' }, line);
  n.dataset.peer = p.id;
  if (p.outdated) n.append(make('p', { className: 'warn', textContent: 'Versions differ. May not work well.', title: 'Update the extension on both devices' }));
  if (!p.online) return n;
  if (p.trusted) {
    line.append(button(`send-${p.id}`, {
      textContent: 'Send Tab', title: `Open your current tab on ${p.name}`, disabled: p.blocked, onclick: act(() => call('sendTab', { id: p.id })),
    }));
  }
  line.append(button(`menu-${p.id}`, {
    className: 'dots', innerHTML: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="2.5" cy="7" r="1.4"/><circle cx="7" cy="7" r="1.4"/><circle cx="11.5" cy="7" r="1.4"/></svg>', ariaLabel: `Options for ${p.name}`, ariaExpanded: String(open),
    onclick: () => { menuFor = open ? null : p.id; render(); },
  }));
  if (open) {
    const menu = make('div', { className: 'menu' }, make('div', { className: 'seg', role: 'group', ariaLabel: `Position of ${p.name}` },
      ...Object.entries(NAMES).map(([side, textContent]) => button(`${side}-${p.id}`, {
        className: `arrow ${side}`, title: textContent, ariaLabel: textContent, ariaPressed: String(p.side === side), onclick: act(() => call('place', { id: p.id, side })),
      }))));
    // Thiết bị bị thiết bị khác chiếm chỗ vẫn còn quyền, nên vẫn phải ngắt được.
    if (p.side || p.trusted) {
      menu.append(button(`out-${p.id}`, {
        className: 'out', textContent: 'Disconnect',
        onclick: act(() => { menuFor = null; return call('place', { id: p.id, side: null }); }),
      }));
    }
    n.append(menu);
  }
  return n;
}

// ---------- Kiểu con trỏ ----------
const { shapes, colors, clean, svg } = globalThis.UTC_CURSORS;
let look = clean();
function drawLook() {
  $('shapes').replaceChildren(...Object.entries(shapes).map(([shape, { name }]) => {
    const b = button(`shape-${shape}`, { title: name, ariaLabel: name, ariaPressed: String(look.shape === shape), onclick: () => setLook({ shape }) });
    b.innerHTML = svg({ shape, color: look.color }, 22);
    return b;
  }));
  $('colors').replaceChildren(...Object.entries(colors).map(([name, color]) => {
    const b = button(`color-${color}`, { title: name, ariaLabel: name, ariaPressed: String(look.color === color), onclick: () => setLook({ color }) });
    b.style.setProperty('--c', color);
    return b;
  }));
  $('preview').innerHTML = svg(look, 20);
  $('label').checked = look.label;
}
function setLook(change) {
  const focus = document.activeElement?.dataset.key;
  look = clean({ ...look, ...change });
  chrome.storage.local.set({ cursor: look });
  drawLook();
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}
$('label').onchange = () => setLook({ label: $('label').checked });
chrome.storage.local.get('cursor').then((r) => { look = clean(r.cursor); drawLook(); });

const setShift = (on) => {
  needShift = on;
  $('shift').checked = on;
  drawn = '';
  render().catch(() => {});
};
$('shift').onchange = () => {
  chrome.storage.local.set({ needShift: $('shift').checked });
  setShift($('shift').checked);
};
chrome.storage.local.get('needShift').then((r) => setShift(r.needShift !== false));

$('allow').onchange = act(() => call('allow', { on: $('allow').checked }));
$('name').onchange = act(async () => {
  await call('rename', { name: $('name').value });
  $('name').value = (await call('state')).me.name; // để trống thì giữ tên cũ
});
$('name').onkeydown = (e) => { if (e.key === 'Enter') $('name').blur(); };
$('retry').onclick = act(() => call('reconnect'));
// Chép mã vào clipboard. Không được thì hiện mã ra để tự chép.
async function share(code, next) {
  try {
    await navigator.clipboard.writeText(code);
    $('code').value = '';
    $('codeHelp').textContent = `Code copied. ${next}`;
  } catch {
    $('code').value = code;
    $('code').select();
    $('codeHelp').textContent = `Copy the code below. ${next}`;
  }
  canConnect();
}
const canConnect = () => { $('use').disabled = !$('code').value.trim(); };
$('code').oninput = canConnect;
$('make').onclick = act(async () => share(await call('makeCode'), 'Paste it on the other device, then paste its reply here.'));
$('use').onclick = act(async () => {
  const { reply } = await call('useCode', { code: $('code').value });
  if (reply) return share(reply, 'Paste it on the first device to finish.');
  $('code').value = '';
  canConnect();
  $('codeHelp').textContent = 'Connecting…';
});
render().catch(() => {});
setInterval(() => render().catch(() => {}), 1500);
