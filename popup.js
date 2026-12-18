const $ = (id) => document.getElementById(id);
const W = 104, H = 62, GAP = 7;
const NAMES = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
let dragging = false;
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

function enableDrag(node, peer, home) {
  node.onpointerdown = (e) => {
    if (!peer.online) return;
    node.setPointerCapture(e.pointerId);
    node.classList.add('drag');
    dragging = true;
    const ox = e.clientX - node.offsetLeft, oy = e.clientY - node.offsetTop;
    node.onpointermove = (ev) => {
      put(node, [ev.clientX - ox, ev.clientY - oy]);
      put($('slot'), slots()[sideOf(node)]);
      $('slot').style.display = 'block';
    };
    node.onpointerup = node.onpointercancel = (ev) => {
      node.onpointermove = node.onpointerup = node.onpointercancel = null;
      node.classList.remove('drag');
      dragging = false;
      $('slot').style.display = 'none';
      if (ev.type === 'pointercancel') return put(node, home);
      const side = sideOf(node);
      put(node, slots()[side]);
      if (side !== peer.side) act(() => call('place', { id: peer.id, side }))();
    };
  };
}

async function render() {
  if (dragging || $('list').contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return;
  const { me, allow, peers } = await call('state');
  if (dragging) return;
  for (const p of peers) {
    const small = document.querySelector(`[data-peer="${CSS.escape(p.id)}"] small`);
    if (small) small.textContent = statusOf(p);
  }
  const key = JSON.stringify([me, allow, peers.map((p) => ({ ...p, rtt: 0 }))]);
  if (key === drawn) return;
  drawn = key;
  if (document.activeElement !== $('name')) $('name').value = me.name;
  $('allow').checked = allow;

  const s = slots();
  const monitor = (cls, name, label) => make('div', { className: `mon ${cls}`, title: `${label}: ${name}` },
    make('strong', { textContent: label }), make('span', { textContent: name }));
  const mine = monitor('me', me.name, 'This Tab');
  put(mine, s.me);
  let tray = 0;
  $('map').replaceChildren($('slot'), mine, ...peers.filter((p) => p.online || p.side).map((p) => {
    const n = monitor(`peer${p.online ? '' : ' off'}`, p.name, p.online ? 'Other Tab' : 'Offline');
    const home = p.side ? s[p.side] : [6 + 14 * tray, 6 + 8 * tray++];
    put(n, home);
    enableDrag(n, p, home);
    return n;
  }));
  $('hint').textContent = peers.some((p) => p.side === 'top')
    ? 'For a tab on top, hold Shift as you push through.'
    : peers.some((p) => p.online) ? 'Drag Other Tab to the side you want to push through.' : 'Devices on your account and network appear here.';
  $('list').replaceChildren(...(peers.length ? peers.map(row) : [
    make('div', { className: 'empty', textContent: 'No other devices yet. Install this extension on your other computer.' }),
  ]));
}

const statusOf = (p) => (p.online ? `Connected${p.rtt == null ? '' : ` · ${p.rtt} ms`}` : 'Offline');

function row(p) {
  const n = make('div', { className: `row${p.online ? ' on' : ''}` },
    make('div', { className: 'who' }, make('b', { textContent: p.name, title: p.name }), make('small', { textContent: statusOf(p) })));
  n.dataset.peer = p.id;
  if (!p.online) return n;
  if (p.trusted) n.append(make('button', { textContent: 'Send tab', title: 'Open the current tab on the other device', onclick: act(() => call('sendTab', { id: p.id })) }));
  const sel = make('select', { ariaLabel: `Position of ${p.name}` },
    make('option', { value: '', textContent: 'Not used' }),
    ...Object.entries(NAMES).map(([value, textContent]) => make('option', { value, textContent })));
  sel.value = p.side || '';
  sel.onchange = () => { sel.blur(); act(() => call('place', { id: p.id, side: sel.value || null }))(); };
  n.append(sel);
  return n;
}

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
