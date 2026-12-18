const $ = (id) => document.getElementById(id);
const W = 100, H = 60, GAP = 4;
const NAMES = { left: 'Bên trái', right: 'Bên phải', top: 'Phía trên', bottom: 'Phía dưới' };
let dragging = false;

async function call(op, args = {}) {
  const r = await chrome.runtime.sendMessage({ to: 'bg', op, ...args });
  if (r?.error) throw new Error(r.error);
  return r?.result;
}
const act = (fn) => async () => {
  $('msg').textContent = '';
  try { await fn(); } catch (e) { $('msg').textContent = e.message; }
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

function enableDrag(node, peer, home) {
  node.onpointerdown = (e) => {
    if (!peer.online) return;
    node.setPointerCapture(e.pointerId);
    node.classList.add('drag');
    dragging = true;
    const ox = e.clientX - node.offsetLeft, oy = e.clientY - node.offsetTop;
    node.onpointermove = (ev) => put(node, [ev.clientX - ox, ev.clientY - oy]);
    node.onpointerup = node.onpointercancel = (ev) => {
      node.onpointermove = node.onpointerup = node.onpointercancel = null;
      node.classList.remove('drag');
      dragging = false;
      if (ev.type === 'pointercancel') return put(node, home);
      const s = slots();
      const dx = (node.offsetLeft - s.me[0]) / W, dy = (node.offsetTop - s.me[1]) / H;
      const side = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
      put(node, s[side]);
      if (side !== peer.side) act(() => call('place', { id: peer.id, side }))();
    };
  };
}

async function render() {
  if (dragging || $('list').contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return;
  const { me, peers } = await call('state');
  if (document.activeElement !== $('name')) $('name').value = me.name;

  const s = slots();
  const mine = make('div', { className: 'mon me', textContent: 'Máy này' });
  put(mine, s.me);
  let tray = 0;
  $('map').replaceChildren(mine, ...peers.filter((p) => p.online || p.side).map((p) => {
    const n = make('div', { className: `mon peer${p.online ? '' : ' off'}`, textContent: p.name });
    const home = p.side ? s[p.side] : [6 + 14 * tray, 6 + 8 * tray++];
    put(n, home);
    enableDrag(n, p, home);
    return n;
  }));

  $('list').replaceChildren(...(peers.length ? peers.map(row) : [
    make('p', { textContent: 'Chưa thấy máy nào. Hãy cài extension này trên máy kia.' }),
  ]));
}

function row(p) {
  const head = make('div', { className: 'head' },
    make('span', { className: 'dot' }),
    make('b', { textContent: p.name, title: p.name }),
    make('span', { textContent: p.online ? `Đã kết nối${p.rtt == null ? '' : ` · ${p.rtt} ms`}` : 'Ngoại tuyến' }));
  const acts = make('div', { className: 'acts' });
  if (p.pending) {
    acts.append(
      make('button', { className: 'main', textContent: 'Cho phép', onclick: act(() => call('accept', { id: p.id })) }),
      make('button', { textContent: 'Từ chối', onclick: act(() => call('reject', { id: p.id })) }));
    return make('div', { className: 'row on' }, head,
      make('p', { textContent: `Máy này muốn điều khiển chuột và bàn phím qua lại với bạn (${NAMES[p.pending].toLowerCase()}).` }), acts);
  }
  if (p.online) {
    const sel = make('select', { ariaLabel: `Vị trí của ${p.name}` },
      make('option', { value: '', textContent: 'Không dùng' }),
      ...Object.entries(NAMES).map(([value, textContent]) => make('option', { value, textContent })));
    sel.value = p.side || '';
    sel.onchange = () => { sel.blur(); act(() => call('place', { id: p.id, side: sel.value || null }))(); };
    acts.append(sel);
    if (p.trusted) acts.append(make('button', { textContent: 'Gửi tab này', onclick: act(() => call('sendTab', { id: p.id })) }));
  }
  return make('div', { className: `row${p.online ? ' on' : ''}` }, head, acts);
}

$('name').onchange = act(() => call('rename', { name: $('name').value }));
$('retry').onclick = act(() => call('reconnect'));
$('make').onclick = act(async () => {
  $('code').value = await call('makeCode');
  $('code').select();
  $('codeHelp').textContent = 'Chép mã này sang máy kia, bấm "Dùng mã này", rồi chép mã trả lời về đây.';
});
$('use').onclick = act(async () => {
  const r = await call('useCode', { code: $('code').value });
  if (r.reply) {
    $('code').value = r.reply;
    $('code').select();
    $('codeHelp').textContent = 'Chép mã trả lời này về máy đầu tiên rồi bấm "Dùng mã này" ở đó.';
  } else {
    $('code').value = '';
    $('codeHelp').textContent = 'Đang kết nối…';
  }
});
render();
setInterval(() => render().catch(() => {}), 1500);
