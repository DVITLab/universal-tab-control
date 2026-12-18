const $ = (id) => document.getElementById(id);
const W = 104, H = 62, GAP = 7;
const NAMES = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
let dragging = false;
let menuFor = null; // id của máy đang mở menu ⋯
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
    node.onpointermove = (ev) => {
      put(node, [ev.clientX - ox, ev.clientY - oy]);
      aim(sideOf(node));
    };
    node.onpointerup = node.onpointercancel = (ev) => {
      node.onpointermove = node.onpointerup = node.onpointercancel = null;
      node.classList.remove('drag');
      dragging = false;
      aim(null);
      if (ev.type === 'pointercancel') return put(node, home);
      const side = sideOf(node);
      put(node, slots()[side]);
      if (side !== peer.side) act(() => call('place', { id: peer.id, side }))();
    };
  };
}

async function render() {
  if (dragging) return;
  const { me, allow, peers } = await call('state');
  if (dragging) return;
  for (const p of peers) {
    const node = document.querySelector(`[data-peer="${CSS.escape(p.id)}"]`);
    if (!node) continue;
    node.querySelector('i').textContent = statusOf(p);
  }
  const key = JSON.stringify([me, allow, menuFor, peers.map((p) => ({ ...p, rtt: 0 }))]);
  if (key === drawn) return;
  drawn = key;
  if (document.activeElement !== $('name')) $('name').value = me.name;
  $('allow').checked = allow;
  drawLook();

  const s = slots();
  const monitor = (cls, name, label) => make('div', { className: `mon ${cls}`, title: `${label}: ${name}` },
    make('strong', { textContent: name }), make('span', { textContent: label }));
  const mine = monitor('me', me.name, 'This Tab');
  put(mine, s.me);
  let tray = 0;
  $('map').replaceChildren(...targets, mine, ...peers.filter((p) => p.online || p.side).map((p) => {
    const n = monitor(`peer${p.online ? '' : ' off'}`, p.name, p.online ? 'Other Tab' : 'Offline');
    const home = p.side ? s[p.side] : [6 + 14 * tray, 6 + 8 * tray++];
    put(n, home);
    enableDrag(n, p, home);
    return n;
  }));
  $('hint').textContent = peers.some((p) => p.side === 'top')
    ? 'For a tab on top, hold Shift as you push through.'
    : peers.some((p) => p.online) ? 'Drag a device to the side you want to push through.' : 'Devices on your account and network appear here.';
  const focus = document.activeElement?.dataset.key;
  $('list').replaceChildren(...(peers.length ? peers.map(row) : [
    make('div', { className: 'empty', textContent: 'No other devices online. Install this extension on your other computer.' }),
  ]));
  if (focus) document.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
}

const statusOf = (p) => (!p.online ? ' · Offline' : !p.side ? ' · Available' : p.rtt == null ? ' · Connected' : ` · ${p.rtt} ms`);

function button(key, props) {
  const b = make('button', props);
  b.dataset.key = key; // để giữ tiêu điểm bàn phím khi vẽ lại
  return b;
}

function row(p) {
  const open = p.online && menuFor === p.id;
  const line = make('div', { className: 'row' },
    make('div', { className: 'who' },
      make('b', { title: p.name }, p.name, make('i', { textContent: statusOf(p) })),
      make('small', { textContent: p.outdated ? 'Versions differ. Update both devices.' : '' })));
  const n = make('div', { className: p.online && p.side ? 'on' : '' }, line);
  n.dataset.peer = p.id;
  if (!p.online) return n;
  if (p.trusted) {
    line.append(button(`send-${p.id}`, {
      textContent: 'Send tab', title: `Open your current tab on ${p.name}`, onclick: act(() => call('sendTab', { id: p.id })),
    }));
  }
  line.append(button(`menu-${p.id}`, {
    className: 'more-btn', textContent: '•••', ariaLabel: `Options for ${p.name}`, ariaExpanded: String(open),
    onclick: () => { menuFor = open ? null : p.id; render(); },
  }));
  if (open) {
    const menu = make('div', { className: 'menu', role: 'group', ariaLabel: `Position of ${p.name}` },
      ...Object.entries(NAMES).map(([side, textContent]) => button(`${side}-${p.id}`, {
        className: `arrow ${side}`, title: textContent, ariaLabel: textContent, ariaPressed: String(p.side === side), onclick: act(() => call('place', { id: p.id, side })),
      })));
    if (p.side) {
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
const { shapes, colors, clean, svg, ink } = globalThis.UTC_CURSORS;
let look = clean();
function drawLook() {
  $('shapes').replaceChildren(...Object.entries(shapes).map(([shape, { name }]) => {
    const b = button(`shape-${shape}`, { title: name, ariaLabel: name, ariaPressed: String(look.shape === shape), onclick: () => setLook({ shape }) });
    b.innerHTML = svg({ shape, color: look.color }, 27);
    return b;
  }));
  $('colors').replaceChildren(...Object.entries(colors).map(([name, color]) => {
    const b = button(`color-${color}`, { title: name, ariaLabel: name, ariaPressed: String(look.color === color), onclick: () => setLook({ color }) });
    b.style.setProperty('--c', color);
    return b;
  }));
  $('preview').innerHTML = svg(look, 22);
  $('label').checked = look.label;
  if (!look.label) return;
  const tag = make('b', { textContent: $('name').value || 'This device' });
  tag.style.cssText = `background:${look.color};color:${ink(look.color)}`;
  $('preview').append(tag);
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

$('allow').onchange = act(() => call('allow', { on: $('allow').checked }));
$('name').onchange = act(() => call('rename', { name: $('name').value }));
$('retry').onclick = act(() => call('reconnect'));
$('make').onclick = act(async () => {
  $('code').value = await call('makeCode');
  $('code').select();
  $('codeHelp').textContent = 'Copy this code to the other device and choose “Use code” there. Then bring its reply code back here.';
});
$('use').onclick = act(async () => {
  const r = await call('useCode', { code: $('code').value });
  if (r.reply) {
    $('code').value = r.reply;
    $('code').select();
    $('codeHelp').textContent = 'Copy this reply code to the first device and choose “Use code” there.';
  } else {
    $('code').value = '';
    $('codeHelp').textContent = 'Connecting…';
  }
});
render();
setInterval(() => render().catch(() => {}), 1500);
