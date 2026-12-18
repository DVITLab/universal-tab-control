(() => {
  if (globalThis.__universalMouse) return;
  globalThis.__universalMouse = true;

  const SIDES = ['left', 'right', 'top', 'bottom'];
  const NEED_SHIFT = { top: true }; // cạnh trên là đường lên thanh tab, nên phải giữ Shift
  let edges = {};
  let armed = null;       // cạnh vừa dùng, chỉ bật lại khi chuột đã rời xa cạnh
  let cap = null;         // đang điều khiển máy khác: {port, dx, dy, raf, ready}
  let controlled = false; // đang bị máy khác điều khiển
  let hintTimer, busy = false;

  // ---------- Giao diện vẽ lên trang ----------
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
  const root = host.attachShadow({ mode: 'closed' });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    .strip{position:fixed;pointer-events:auto}
    .left,.right{top:0;bottom:0;width:2px}.top,.bottom{left:0;right:0;height:2px}
    .left{left:0}.right{right:0}.top{top:0}.bottom{bottom:0}
    #cursor{position:fixed;left:0;top:0;width:24px;height:24px;display:none;will-change:transform;filter:drop-shadow(0 1px 2px #0008)}
    #shade{position:fixed;inset:0;display:none;background:#0b122066;pointer-events:auto;cursor:none}
    #note{position:fixed;display:none;font:500 14px/1.4 system-ui,sans-serif;color:#fff;background:#1c2536;border:0;border-radius:10px;padding:10px 16px;box-shadow:0 4px 16px #0006}
    #note.click{pointer-events:auto;cursor:pointer;background:#1f6feb}
    textarea{position:fixed;left:50%;top:50%;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none}
  `);
  root.adoptedStyleSheets = [style];
  const el = (tag, id) => { const n = document.createElement(tag); n.id = id; root.append(n); return n; };
  const shade = el('div', 'shade');
  const ime = el('textarea', 'ime');
  ime.tabIndex = -1;
  ime.setAttribute('aria-hidden', 'true');
  const note = el('button', 'note');
  note.tabIndex = -1;
  const cursor = el('div', 'cursor');
  cursor.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M2 1v18l4.7-4.4 3 6.9 3.1-1.3-3-6.8H16z" fill="#1f6feb" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';

  const mount = () => {
    if (document.documentElement && !host.isConnected) document.documentElement.append(host);
  };
  const strips = {};
  function drawStrips() {
    for (const s of SIDES) {
      // Thanh mỏng giúp nhận ra cạnh cả khi sát mép là iframe. Bỏ qua nếu có thanh cuộn ở đó.
      const scrollbar = (s === 'right' && innerWidth > document.documentElement.clientWidth)
        || (s === 'bottom' && innerHeight > document.documentElement.clientHeight);
      const want = edges[s] && !controlled && !scrollbar;
      if (want && !strips[s]) {
        strips[s] = document.createElement('div');
        strips[s].className = `strip ${s}`;
        root.prepend(strips[s]);
      } else if (!want && strips[s]) { strips[s].remove(); delete strips[s]; }
    }
  }
  function say(text, { onClick, ms = 3000, x = innerWidth / 2, y = 48 } = {}) {
    mount();
    clearTimeout(hintTimer);
    note.textContent = text;
    note.className = onClick ? 'click' : '';
    note.onclick = onClick || null;
    note.style.display = 'block';
    const r = note.getBoundingClientRect();
    note.style.left = `${Math.max(8, Math.min(innerWidth - r.width - 8, x - r.width / 2))}px`;
    note.style.top = `${Math.max(8, Math.min(innerHeight - r.height - 8, y - r.height / 2))}px`;
    if (ms) hintTimer = setTimeout(hush, ms);
  }
  const hush = () => { clearTimeout(hintTimer); note.style.display = 'none'; };

  // ---------- Phát hiện chạm cạnh ----------
  const dist = (s, e) => ({ left: e.clientX, right: innerWidth - 1 - e.clientX, top: e.clientY, bottom: innerHeight - 1 - e.clientY })[s];
  const ratioOf = (s, e) => (s === 'left' || s === 'right' ? e.clientY / innerHeight : e.clientX / innerWidth);

  function checkEdge(e, leaving) {
    if (!e.isTrusted || cap || controlled || busy || e.buttons) return;
    if (armed && dist(armed, e) > 30) armed = null;
    for (const s of SIDES) {
      if (!edges[s] || s === armed || dist(s, e) > (leaving ? 12 : 1)) continue;
      if (NEED_SHIFT[s] && !e.shiftKey) continue;
      armed = s;
      go(s, ratioOf(s, e), e);
      return;
    }
  }
  addEventListener('mousemove', (e) => checkEdge(e, false), true);
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) checkEdge(e, true); }, true);

  async function go(side, ratio, at) {
    const target = edges[side];
    if (!target) return;
    busy = true;
    mount();
    try {
      await shade.requestPointerLock();
    } catch {
      // Chrome đòi một cú click trước khi cho khóa chuột.
      say(`Bấm để sang ${target.name}`, {
        x: at.clientX, y: at.clientY,
        onClick: (e) => { if (e.isTrusted) { hush(); go(side, ratio, at); } },
      });
      return;
    } finally { busy = false; }
    begin(side, ratio, target);
  }

  // ---------- Máy chính: giữ chuột và đẩy sự kiện đi ----------
  function begin(side, ratio, target) {
    let port;
    try { port = chrome.runtime.connect({ name: 'capture' }); } catch {
      document.exitPointerLock();
      say('Extension vừa cập nhật, hãy tải lại trang');
      return;
    }
    // x, y là tổng quãng đường từ lúc sang máy: mất một gói thì gói sau tự bù.
    cap = { port, sid: Math.random(), seq: 0, x: 0, y: 0, wx: 0, wy: 0, moved: false, ts: performance.now(), raf: 0, timer: 0, mod: 0, prevFocus: document.activeElement };
    const mine = cap;
    port.onMessage.addListener((m) => {
      if (cap !== mine) return;
      if (m.t === 'entered') say(`Đang điều khiển ${target.name} · Esc để quay lại`);
      else end(m.reason);
    });
    port.onDisconnect.addListener(() => { if (cap === mine) end('Mất kết nối với extension'); });
    port.postMessage({ t: 'enter', sid: cap.sid, peer: target.id, side, ratio });
    shade.style.display = 'block';
    ime.value = '';
    ime.focus({ preventScroll: true });
  }

  function end(reason) {
    if (!cap) return;
    const c = cap;
    cap = null;
    cancelAnimationFrame(c.raf);
    clearTimeout(c.timer);
    c.port.disconnect(); // offscreen sẽ báo máy kia thoát
    shade.style.display = 'none';
    ime.blur();
    c.prevFocus?.focus?.({ preventScroll: true });
    if (document.pointerLockElement === host) document.exitPointerLock();
    reason ? say(reason) : hush();
  }

  const modOf = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  function flush() {
    if (!cap) return;
    cancelAnimationFrame(cap.raf);
    cap.raf = 0;
    if (cap.moved) {
      cap.moved = false;
      emit({ t: 'm' });
      // Kênh chuột có thể rớt gói, nên chốt lại vị trí cuối qua kênh tin cậy khi chuột dừng.
      clearTimeout(cap.timer);
      cap.timer = setTimeout(() => { if (cap) emit({ t: 'm', sure: 1 }); }, 40);
    }
    if (cap.wx || cap.wy) emit({ t: 'w', wx: cap.wx, wy: cap.wy });
    cap.wx = cap.wy = 0;
  }
  // Mọi sự kiện đều kèm vị trí chuột, để click luôn rơi đúng chỗ.
  const emit = (m) => cap.port.postMessage({ mod: cap.mod, ...m, sid: cap.sid, seq: ++cap.seq, ts: cap.ts, x: cap.x, y: cap.y });
  const post = (m) => { flush(); emit(m); };

  const forward = {
    mousemove(e) {
      cap.x += e.movementX; cap.y += e.movementY; cap.mod = modOf(e); cap.moved = true; cap.ts = e.timeStamp;
      cap.raf ||= requestAnimationFrame(flush);
    },
    mousedown(e) { post({ t: 'b', down: 1, button: e.button, n: e.detail, mod: modOf(e) }); },
    mouseup(e) { post({ t: 'b', down: 0, button: e.button, n: e.detail, mod: modOf(e) }); },
    wheel(e) {
      const k = [1, 16, innerHeight][e.deltaMode];
      cap.wx += e.deltaX * k; cap.wy += e.deltaY * k; cap.mod = modOf(e);
      cap.raf ||= requestAnimationFrame(flush);
    },
    keydown(e) {
      const k = { t: 'k', down: 1, key: e.key, code: e.code, vk: e.keyCode, repeat: e.repeat, mod: modOf(e) };
      post(k);
      // macOS không phát keyup của phím thường khi đang giữ Cmd.
      if (e.metaKey && e.key !== 'Meta') post({ ...k, down: 0 });
    },
    keyup(e) { post({ t: 'k', down: 0, key: e.key, code: e.code, vk: e.keyCode, mod: modOf(e) }); },
  };
  const swallow = ['click', 'dblclick', 'auxclick', 'contextmenu', 'keypress', 'pointerdown', 'pointerup', 'pointermove',
    'pointerrawupdate', 'mouseover', 'mouseout', 'copy', 'cut', 'paste', 'dragstart', 'selectstart'];
  for (const type of [...Object.keys(forward), ...swallow]) {
    addEventListener(type, (e) => {
      if (!cap || !e.isTrusted) return;
      e.stopImmediatePropagation();
      // Bộ gõ (Telex...) đang xử lý phím này: để nó ghép chữ trong ô ẩn, gửi kết quả ở compositionend.
      if (type.startsWith('key') && (e.isComposing || e.keyCode === 229)) return;
      e.preventDefault();
      forward[type]?.(e);
    }, { capture: true, passive: false });
  }
  for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input']) {
    addEventListener(type, (e) => {
      if (!cap) return;
      e.stopImmediatePropagation();
      // Chữ chèn thẳng, không qua phím: bảng emoji, đọc chính tả, một số bộ gõ.
      if (type === 'input' && !e.isComposing && e.inputType === 'insertText' && e.data) {
        post({ t: 'text', text: e.data });
        ime.value = '';
      }
      if (type === 'compositionend') {
        if (e.data) post({ t: 'text', text: e.data });
        setTimeout(() => { ime.value = ''; });
      }
    }, true);
  }
  document.addEventListener('pointerlockchange', () => {
    if (cap && document.pointerLockElement !== host) end(); // Esc, đổi cửa sổ, v.v.
  });
  addEventListener('blur', (e) => { if (e.target === window) end(); });
  addEventListener('pagehide', () => end());

  // ---------- Máy phụ: con trỏ ảo ----------
  function showCursor(on) {
    controlled = on;
    samples = []; lateness = [];
    cursor.style.display = on ? 'block' : 'none';
    if (on) mount();
    drawStrips();
  }
  const moveCursor = (x, y, down) => {
    cursor.style.transform = `translate(${x - 2}px,${y - 1}px)${down ? ' scale(.85)' : ''}`;
  };
  // Wifi giao gói không đều (im rồi dồn cụm). Phát lại theo mốc thời gian của máy chính,
  // chậm hơn một khoảng `delay` vừa đủ che độ chập chờn đo được.
  const MAX_DELAY = 70;
  let samples = [], lateness = [], delay = 0, playing = 0, down = false;
  function onMove(m) {
    down = m.down;
    const last = samples.at(-1);
    if (!Number.isFinite(m.ts) || m.snap) {
      samples = Number.isFinite(m.ts) ? [{ t: m.ts, x: m.x, y: m.y }] : [];
      moveCursor(m.x, m.y, down);
      return;
    }
    if (last && m.ts <= last.t) return;
    if (!m.sure) {
      lateness.push(performance.now() - m.ts);
      if (lateness.length > 90) lateness.shift();
      const sorted = [...lateness].sort((a, b) => a - b);
      const want = Math.min(MAX_DELAY, sorted[Math.floor(sorted.length * 0.95)] - sorted[0] + 4);
      delay += (want - delay) * (want > delay ? 0.3 : 0.02); // tăng nhanh, giảm từ từ
    }
    // Chuột vừa đứng yên: giữ chỗ cũ tới sát lúc bắt đầu di chuyển lại.
    if (last && m.ts - last.t > 60) samples.push({ ...last, t: m.ts - 16 });
    samples.push({ t: m.ts, x: m.x, y: m.y });
    playing ||= requestAnimationFrame(play);
  }
  function play() {
    playing = 0;
    if (!samples.length || !controlled) return;
    const t = performance.now() - (lateness.length ? Math.min(...lateness) : 0) - delay;
    while (samples.length > 1 && samples[1].t <= t) samples.shift();
    const [a, b] = samples;
    const k = b ? Math.max(0, (t - a.t) / (b.t - a.t)) : 1;
    if (b) moveCursor(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, down);
    else if (t >= a.t) { moveCursor(a.x, a.y, down); return; }
    playing = requestAnimationFrame(play);
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m.op === 'cursor-show') { end(); showCursor(true); reply({ w: innerWidth, h: innerHeight }); }
    else if (m.op === 'cursor-move') onMove(m);
    else if (m.op === 'cursor-hide') showCursor(false);
  });
  const toBg = (m) => chrome.runtime.sendMessage({ to: 'bg', ...m }).catch(() => null);
  addEventListener('resize', () => {
    drawStrips();
    if (controlled) toBg({ op: 'view', w: innerWidth, h: innerHeight });
  });

  // ---------- Khởi động ----------
  const setEdges = (v) => { edges = v || {}; mount(); drawStrips(); };
  chrome.storage.local.get('edges').then((r) => setEdges(r.edges));
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.edges) setEdges(c.edges.newValue); });
  addEventListener('DOMContentLoaded', () => { mount(); drawStrips(); });
  addEventListener('load', drawStrips);
  // Trang vừa chuyển trong lúc bị điều khiển: vẽ lại con trỏ.
  toBg({ op: 'hello' }).then((p) => { if (p) { showCursor(true); moveCursor(p.x, p.y); toBg({ op: 'view', w: innerWidth, h: innerHeight }); } });
})();
