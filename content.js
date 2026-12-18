(() => {
  if (globalThis.__universalMouse?.()) return;
  globalThis.__universalMouse = () => !!chrome.runtime?.id; // false once an extension update has cut this copy off
  // Every listener goes through here, so a copy left over from before an update can be switched off.
  const life = new AbortController();
  const listeners = [];
  const on = (target, type, fn, opt) => {
    listeners.push([target, type, fn, { ...(typeof opt === 'object' ? opt : { capture: !!opt }), signal: life.signal }]);
    target.addEventListener(...listeners.at(-1).slice(1));
  };
  document.dispatchEvent(new Event('utc-new-page'));
  on(document, 'utc-new-page', () => { life.abort(); host.remove(); });

  const SIDES = ['left', 'right', 'top', 'bottom'];
  const NEED_SHIFT = { top: true }; // cạnh trên là đường lên thanh tab, nên phải giữ Shift
  const { clean, svg, ink, shapes } = globalThis.UTC_CURSORS;
  let myCursor = clean(); // kiểu con trỏ của máy này khi sang máy khác
  let edges = {};
  let armed = null;       // cạnh vừa dùng, chỉ bật lại khi chuột đã rời xa cạnh
  let cap = null;         // đang điều khiển máy khác: {port, dx, dy, raf, ready}
  let controlled = false; // đang bị máy khác điều khiển
  let hintTimer, busy = false;
  let dwell = 0;          // hẹn giờ mở cạnh khi chuột dừng sát mép
  let rested = false;     // đã mở rồi, đợi chuột rời cạnh mới mở lại
  let paused = false;     // người dùng tắt cạnh trên trang này

  // ---------- Giao diện vẽ lên trang ----------
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
  const root = host.attachShadow({ mode: 'closed' });
  const style = new CSSStyleSheet();
  // Frost khi hệ thống ở chế độ sáng, Smoke khi ở chế độ tối.
  style.replaceSync(`
    :host{--accent:#0a6fe8;--tint:#ffffff59;--panel:linear-gradient(160deg,#ffffffd1,#ffffffa3);--fg:#1b1b1d;--dim:#48484d;--key:#ffffffd9;--rim:#fff;--toast:#ffffffd1;--menu:#ffffffe0;--shadow:#00000026;--sat:1.5;--lens:1.05;--g0:#ffffff8c;--g1:#ffffff59;--g2:#ffffffa6}
    @media(prefers-color-scheme:dark){:host{--tint:#00000040;--panel:linear-gradient(160deg,#2c2c2ed1,#161617cc);--fg:#fff;--dim:#d2d2d6;--key:#ffffff2b;--rim:#ffffff8c;--toast:#242427d1;--menu:#242427e6;--shadow:#00000059;--lens:.9;--g0:#1c1c1ea6;--g1:#2c2c2e8c;--g2:#48484c99}}
    .strip{position:fixed;pointer-events:auto}
    .left,.right{top:0;bottom:0;width:2px}.top,.bottom{left:0;right:0;height:2px}
    .left{left:0}.right{right:0}.top{top:0}.bottom{bottom:0}
    #cursor{position:fixed;left:0;top:0;width:0;height:0;display:none;will-change:transform;filter:drop-shadow(0 2px 5px #00000047)}
    #cursor>*{position:absolute}
    #cursor .ptr{transition:transform .08s}
    #cursor.down .ptr{transform:scale(.85)}
    #cursor .name{padding:4px 11px 5px;border-radius:99px;font:600 12px/1.3 system-ui,sans-serif;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis}
    #cursor.menu .name{visibility:hidden}
    #shade{position:fixed;inset:0;visibility:hidden;opacity:0;pointer-events:none;cursor:none;display:grid;place-items:center;padding:24px;color:var(--fg);font-family:system-ui,sans-serif;background:var(--tint);backdrop-filter:blur(22px) saturate(var(--sat));transition:opacity .2s}
    #shade .panel{display:grid;justify-items:center;gap:8px;text-align:center;padding:22px 32px;border-radius:20px;background:var(--panel);box-shadow:inset 0 1px 0 var(--rim),inset 0 0 0 .5px var(--rim),0 18px 50px var(--shadow)}
    #shade.hold{visibility:visible;pointer-events:auto}
    #shade.on{opacity:1}
    #shade .to{font-size:13px;font-weight:500;color:var(--dim);max-width:70vw;overflow:hidden;text-overflow:ellipsis}
    #shade .exit{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:.35em;font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.01em}
    #shade kbd{font:inherit;font-size:.8em;letter-spacing:0;padding:.08em .5em .14em;border-radius:.28em;background:var(--key);box-shadow:inset 0 1px 0 var(--rim),0 1px 4px var(--shadow),0 0 0 .5px var(--shadow)}
    #shade .alt{font-size:12px;color:var(--dim)}
    @media(prefers-reduced-motion:reduce){#shade{transition:none}}
    #note{position:fixed;display:none;font:500 13px/1.4 system-ui,sans-serif;color:var(--fg);background:var(--toast);backdrop-filter:blur(18px) saturate(var(--sat));border-radius:99px;padding:9px 18px;box-shadow:inset 0 1px 0 var(--rim),0 8px 24px var(--shadow);white-space:nowrap}
    #gate{position:fixed;display:none;pointer-events:auto;cursor:pointer;border:0;padding:0;background:none;outline:0}
    .act{position:fixed;left:0;top:0;width:32px;height:32px;display:none;place-items:center;padding:0;border:0;border-radius:50%;pointer-events:auto;cursor:pointer;color:var(--fg);background:var(--key);box-shadow:inset 0 1px 0 var(--rim),0 0 0 .5px var(--shadow),0 2px 8px var(--shadow)}
    .act svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
    .act:hover{background:var(--accent);color:#fff}
    #tip{position:fixed;display:none;font:500 12.5px/1.3 system-ui,sans-serif;color:var(--fg);background:var(--toast);backdrop-filter:blur(18px) saturate(var(--sat));border-radius:99px;padding:6px 12px;white-space:nowrap;box-shadow:inset 0 1px 0 var(--rim),0 4px 14px var(--shadow)}
    #veil{position:fixed;inset:0;display:none;pointer-events:auto;cursor:default}
    #menu{position:fixed;display:none;min-width:210px;max-width:300px;max-height:calc(100vh - 16px);overflow-y:auto;box-sizing:border-box;padding:5px;border-radius:10px;pointer-events:auto;cursor:default;font:13px/1.3 system-ui,sans-serif;color:var(--fg);background:var(--menu);backdrop-filter:blur(24px) saturate(var(--sat));box-shadow:inset 0 1px 0 var(--rim),0 0 0 .5px var(--shadow),0 14px 40px var(--shadow)}
    #menu button{display:block;width:100%;padding:4px 10px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #menu button.hot{background:var(--accent);color:#fff}
    #menu button:disabled{opacity:.38}
    #menu hr{height:1px;margin:5px 10px;border:0;background:currentColor;opacity:.14}
    @media(prefers-reduced-transparency:reduce){:host{--tint:#e8e8ebf2;--panel:#fff;--toast:#fff;--menu:#fff}}
    @media(prefers-reduced-transparency:reduce) and (prefers-color-scheme:dark){:host{--tint:#161617f2;--panel:#2a2a2d;--toast:#2a2a2d;--menu:#2a2a2d}}
    #mini{position:fixed;left:0;top:0;width:26px;height:26px;display:none;filter:drop-shadow(0 2px 3px #0007)}
    #mini svg{transform-origin:center;animation:nudge .9s ease-in-out infinite alternate}
    @keyframes nudge{from{transform:scale(1)}to{transform:scale(1.14)}}
    @media(prefers-reduced-motion:reduce){#mini svg{animation:none}}
    #bulge,#lens{position:fixed;left:0;top:0;transform-origin:0 0;display:none}
    #bulge{width:1px;height:1px;overflow:visible;filter:drop-shadow(0 3px 10px #00000059)}
    #bulge path{fill:url(#um-fill);stroke:url(#um-rim);stroke-width:1.6}
    #lens{width:80px;height:600px;backdrop-filter:blur(14px) saturate(var(--sat)) brightness(var(--lens))}
    textarea{position:fixed;left:50%;top:50%;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none}
  `);
  root.adoptedStyleSheets = [style];
  const el = (tag, id) => { const n = document.createElement(tag); n.id = id; root.append(n); return n; };
  const shade = el('div', 'shade');
  const ime = el('textarea', 'ime');
  ime.tabIndex = -1;
  ime.setAttribute('aria-hidden', 'true');
  const note = el('div', 'note');
  const cursor = el('div', 'cursor');

  // Phần cạnh tab phồng lên khi con trỏ đẩy qua, giống Universal Control.
  const svgNS = 'http://www.w3.org/2000/svg';
  const blob = document.createElementNS(svgNS, 'svg');
  blob.id = 'bulge';
  const grad = (id, axis, stops) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" ${axis}>${
    stops.map(([at, color, alpha = 1]) => `<stop offset="${at}" style="stop-color:${color};stop-opacity:${alpha}"/>`).join('')}</linearGradient>`;
  blob.innerHTML = `<defs>${
    grad('um-fill', 'x1="0" x2="54"', [[0, 'var(--g0)'], [0.6, 'var(--g1)'], [1, 'var(--g2)']])
  }${grad('um-rim', 'x1="0" y1="-200" x2="0" y2="200"', [[0, '#ffffff', 0], [0.5, '#ffffff', 1], [1, '#ffffff', 0]])
  }</defs>`;
  const blobPath = blob.appendChild(document.createElementNS(svgNS, 'path'));
  // Lớp kính làm mờ nội dung trang phía sau, cắt theo đúng hình phồng.
  const LENS = 300; // nửa chiều dài tối đa
  const lens = root.insertBefore(document.createElement('div'), cursor);
  lens.id = 'lens';
  root.insertBefore(blob, cursor);
  // Con chuột xanh nằm chờ trong phần phồng khi cần một cú click.
  const mini = root.insertBefore(document.createElement('div'), cursor);
  mini.id = 'mini';
  const drawMini = () => { mini.innerHTML = svg(myCursor); };
  drawMini();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const bulge = { side: 'left', at: 0, depth: 0, v: 0, goal: 0, raf: 0 };
  // goal: độ phồng muốn đạt tới (px). from: phồng sẵn chừng này rồi mới nảy về goal.
  function bulgeTo(goal, side, at, from) {
    if (!goal && from == null && !bulge.depth && !bulge.raf) return;
    if (side) {
      if (side !== bulge.side) bulge.depth = bulge.v = 0;
      bulge.side = side;
      bulge.at = at;
    }
    if (from != null) bulge.depth = from;
    bulge.goal = goal;
    mount();
    bulge.raf ||= requestAnimationFrame(stepBulge);
  }
  function stepBulge() {
    bulge.raf = 0;
    bulge.v = (bulge.v + (bulge.goal - bulge.depth) * 0.22) * 0.68;
    bulge.depth += bulge.v;
    if (calm.matches || (Math.abs(bulge.goal - bulge.depth) < 0.1 && Math.abs(bulge.v) < 0.1)) {
      bulge.depth = bulge.goal;
      bulge.v = 0;
    } else bulge.raf = requestAnimationFrame(stepBulge);
    const d = Math.max(0, bulge.depth), n = 110 + d * 2.6, p = bulge.at;
    blob.style.display = d > 0.2 ? 'block' : 'none';
    const shape = (y) => `M-2 ${y - n}C0 ${y - n * 0.5} ${d} ${y - n * 0.45} ${d} ${y}C${d} ${y + n * 0.45} 0 ${y + n * 0.5} -2 ${y + n}Z`;
    blobPath.setAttribute('d', shape(0));
    lens.style.display = blob.style.display;
    lens.style.clipPath = `path("${shape(LENS)}")`;
    const c = d * 0.5;
    const [mx, my] = { left: [c, p], right: [innerWidth - c, p], top: [p, c], bottom: [p, innerHeight - c] }[bulge.side];
    mini.style.transform = `translate(${mx - 13}px,${my - 13}px)`;
    const flat = bulge.side === 'left' || bulge.side === 'right';
    actions.forEach((a, i) => {
      const off = (i ? 1 : -1) * 62;
      a.style.transform = `translate(${mx - 16 + (flat ? 0 : off)}px,${my - 16 + (flat ? off : 0)}px)`;
    });
    const place = `matrix(${{
      left: [1, 0, 0, 1, 0, p], right: [-1, 0, 0, 1, innerWidth, p],
      top: [0, 1, 1, 0, p, 0], bottom: [0, -1, 1, 0, p, innerHeight],
    }[bulge.side]})`;
    blob.style.transform = place;
    lens.style.transform = `${place} translateY(${-LENS}px)`;
  }

  // Chrome đôi khi đòi một cú click mới cho khóa chuột. Khi đó cạnh phồng hẳn ra,
  // con trỏ đang nằm sẵn trên nó nên chỉ cần bấm tại chỗ.
  const gateBtn = root.insertBefore(document.createElement('button'), cursor);
  gateBtn.id = 'gate';
  gateBtn.tabIndex = -1;
  const icon = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`;
  const action = (svg) => {
    const b = root.insertBefore(document.createElement('button'), cursor);
    b.className = 'act';
    b.tabIndex = -1;
    b.innerHTML = icon(svg);
    return b;
  };
  const sendBtn = action('<path d="M17 3 9 11M17 3l-5 14-3-6-6-3z"/>');
  const offBtn = action('<path d="M10 3v6.5M6 5.2a6.5 6.5 0 1 0 8 0"/>');
  const actions = [sendBtn, offBtn];
  const tip = root.insertBefore(document.createElement('div'), cursor);
  tip.id = 'tip';

  // ---------- Menu chuột phải (máy phụ) ----------
  // Tấm trong suốt phủ cả trang khi menu mở: nếu không, cú bấm vào iframe hay PDF sẽ không bao giờ tới được đây để đóng menu.
  const veil = root.insertBefore(document.createElement('div'), cursor);
  veil.id = 'veil';
  const menu = root.insertBefore(document.createElement('div'), cursor);
  menu.id = 'menu';
  menu.setAttribute('role', 'menu');
  let menuOpen = false;
  function openMenu(m) {
    const item = (act, label, enabled = true) => {
      const b = document.createElement('button');
      b.setAttribute('role', 'menuitem');
      b.tabIndex = -1;
      b.dataset.act = act;
      b.textContent = label;
      b.disabled = !enabled;
      return b;
    };
    const groups = [
      m.link && [item('open-link', 'Open link in new tab'), item('copy-link', 'Copy link'), item('send-link', `Send link to ${m.peer}`)],
      m.image && [item('open-image', 'Open image in new tab'), item('copy-image', 'Copy image address')],
      m.editable ? [item('cut', 'Cut', m.selected), item('copy', 'Copy', m.selected), item('paste', 'Paste'), item('all', 'Select all')]
        : m.selected && [item('copy', 'Copy')],
      [item('back', 'Back', m.back), item('forward', 'Forward', m.forward), item('reload', 'Reload')],
      [item('prev-tab', 'Previous tab', m.tabs), item('next-tab', 'Next tab', m.tabs), item('close-tab', 'Close tab', m.tabs)],
      [item('send-page', `Send page to ${m.peer}`)],
    ].filter(Boolean);
    menu.replaceChildren(...groups.flatMap((g, i) => (i ? [document.createElement('hr'), ...g] : g)));
    menu.links = { 'copy-link': m.link, 'copy-image': m.image };
    raise();
    veil.style.display = menu.style.display = 'block';
    menu.scrollTop = 0;
    menuOpen = true;
    cursor.classList.add('menu'); // nhãn tên không che menu
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = `${Math.max(8, m.x + 3 + w > innerWidth - 8 ? m.x - w - 3 : m.x + 3)}px`;
    menu.style.top = `${Math.max(8, Math.min(m.y + 3, innerHeight - h - 8))}px`;
  }
  // Tự dò theo tọa độ: khi trang mở hộp thoại modal, trình duyệt coi mọi thứ bên ngoài (gồm menu này) là không bấm được.
  const within = (n, e) => { const r = n.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom; };
  const itemAt = (e) => [...menu.querySelectorAll('button:enabled')].find((b) => within(b, e));
  on(window, 'pointermove', (e) => {
    if (!menuOpen) return;
    const hot = itemAt(e);
    for (const b of menu.querySelectorAll('button')) b.classList.toggle('hot', b === hot);
  }, { capture: true, passive: true });
  function closeMenu() {
    menuOpen = false;
    veil.style.display = menu.style.display = 'none';
    cursor.classList.remove('menu');
  }
  globalThis.__utcCloseMenu = closeMenu; // frame.js gọi trước mỗi lần bấm phải
  function copyText(text) {
    const had = document.activeElement;
    const box = (document.querySelector('dialog:modal') ?? root).appendChild(document.createElement('textarea'));
    box.value = text;
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    had?.focus?.({ preventScroll: true });
    say(ok ? 'Copied' : 'Couldn’t copy', { ms: 1200 });
  }
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'contextmenu']) {
    on(window, type, (e) => {
      if (!menuOpen || !e.isTrusted) return;
      const inside = within(menu, e);
      if (!inside && e.button === 2) { // bấm phải chỗ khác: mở menu mới ở đó
        if (type === 'mousedown') closeMenu();
        return;
      }
      e.stopImmediatePropagation();
      e.preventDefault(); // giữ nguyên tiêu điểm và vùng đang chọn của trang
      if (type !== 'click') return;
      const act = inside && itemAt(e)?.dataset.act;
      if (inside && !act) return;
      closeMenu();
      if (!act) return;
      if (menu.links[act]) copyText(menu.links[act]);
      else toBg({ op: 'menu-act', act });
    }, true);
  }
  on(window, 'wheel', (e) => { if (menuOpen && !within(menu, e)) closeMenu(); }, { capture: true, passive: true });
  on(window, 'keydown', () => { if (menuOpen) closeMenu(); }, true);

  const DEPTH = 54, REACH = 100, HALF = 160;
  let gate = null; // {side, at, target, tried, timer}. tried: Chrome vừa từ chối khóa chuột, phải bấm
  function openGate(side, target, e, tried) {
    const size = along(side, innerWidth, innerHeight);
    const at = Math.max(Math.min(100, size / 2), Math.min(size - Math.min(100, size / 2), along(side, e.clientX, e.clientY)));
    gate = { side, at, target, tried };
    rested = true;
    gateBtn.setAttribute('aria-label', `Go to ${target.name}`);
    sendBtn.setAttribute('aria-label', `Send tab to ${target.name}`);
    offBtn.setAttribute('aria-label', 'Turn off on this page');
    mini.style.display = 'block';
    for (const a of actions) a.style.display = 'grid';
    const flat = side === 'left' || side === 'right';
    const w = flat ? DEPTH : HALF * 2, h = flat ? HALF * 2 : DEPTH;
    const x = { left: 0, right: innerWidth - w }[side] ?? at - w / 2;
    const y = { top: 0, bottom: innerHeight - h }[side] ?? at - h / 2;
    gateBtn.style.cssText = `display:block;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    bulgeTo(DEPTH, side, at);
    overGate(e);
  }
  // Cạnh đứng yên khi đã mở, để còn bấm được các nút. Chú thích hiện theo nút đang trỏ.
  function overGate(e) {
    clearTimeout(gate.timer);
    gate.timer = setTimeout(closeGate, 5000);
    const hit = actions.find((a) => a.contains(root.elementFromPoint(e.clientX, e.clientY)));
    tip.style.display = hit ? 'block' : 'none';
    if (!hit) return;
    tip.textContent = hit.getAttribute('aria-label');
    const r = hit.getBoundingClientRect(), gap = DEPTH + 10, w = tip.offsetWidth, h = tip.offsetHeight;
    const x = { left: gap, right: innerWidth - gap - w }[gate.side] ?? r.left + 16 - w / 2;
    const y = { top: gap, bottom: innerHeight - gap - h }[gate.side] ?? r.top + 16 - h / 2;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`;
    tip.style.top = `${y}px`;
  }
  function closeGate() {
    if (!gate) return;
    clearTimeout(gate.timer);
    gate = null;
    for (const n of [gateBtn, mini, tip, ...actions]) n.style.display = 'none';
    bulgeTo(0);
  }
  async function sendTab(target) {
    const r = await toBg({ op: 'edge-send', id: target.id });
    say(r?.ok ? `Tab sent to ${target.name}` : 'This tab couldn’t be sent', { ms: 1800 });
  }
  function pause() {
    paused = true;
    edges = {};
    drawStrips();
    say('Edge turned off here. Reload the page to turn it back on.', { ms: 3500 });
  }

  // Bắt ngay ở window để trang web không thấy cú bấm này (tránh đóng menu, mất con trỏ nhập).
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    on(window, type, (e) => {
      if (!gate || e.target !== host) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (type !== 'click' || !e.isTrusted) return;
      const { side, target } = gate;
      const hit = root.elementFromPoint(e.clientX, e.clientY);
      closeGate();
      if (sendBtn.contains(hit)) sendTab(target);
      else if (offBtn.contains(hit)) pause();
      else go(side, ratioOf(side, e), e);
    }, true);
  }

  const mount = () => {
    if (document.documentElement && !host.isConnected) document.documentElement.append(host);
  };
  // Trang dùng document.write() sẽ xóa sạch listener và giao diện của mình: gắn lại.
  let heard = false;
  on(window, 'utc-probe-page', () => { heard = true; }, true);
  new MutationObserver(() => {
    if (life.signal.aborted) return;
    heard = false;
    window.dispatchEvent(new Event('utc-probe-page'));
    if (heard) { // trang chỉ thay thẻ <html>
      if (!host.isConnected) { mount(); if (controlled) raise(); }
      return;
    }
    for (const [target, ...rest] of listeners) target.addEventListener(...rest);
    mount();
    drawStrips();
    if (controlled) raise();
  }).observe(document, { childList: true });
  // Nằm trên cả hộp thoại và popover của trang: thứ mở sau cùng trong top layer nằm trên cùng.
  const raise = () => {
    mount();
    try {
      host.popover = 'manual';
      if (host.matches(':popover-open')) host.hidePopover();
      host.showPopover();
    } catch { /* trang chưa sẵn sàng */ }
  };
  const lower = () => { if (host.matches(':popover-open')) host.hidePopover(); host.removeAttribute('popover'); };
  on(document, 'toggle', (e) => { if (controlled && e.target !== host && e.newState === 'open') raise(); }, true);
  on(document, 'fullscreenchange', () => { if (controlled) raise(); });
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
  function say(text, { ms = 3000 } = {}) {
    mount();
    clearTimeout(hintTimer);
    note.textContent = text;
    note.style.display = 'block';
    const r = note.getBoundingClientRect();
    note.style.left = `${Math.max(8, (innerWidth - r.width) / 2)}px`;
    note.style.top = '28px';
    if (ms) hintTimer = setTimeout(hush, ms);
  }
  const hush = () => { clearTimeout(hintTimer); note.style.display = 'none'; };

  // ---------- Phát hiện chạm cạnh ----------
  const dist = (s, e) => ({ left: e.clientX, right: innerWidth - 1 - e.clientX, top: e.clientY, bottom: innerHeight - 1 - e.clientY })[s];
  const along = (s, x, y) => (s === 'left' || s === 'right' ? y : x);
  const ratioOf = (s, e) => (s === 'left' || s === 'right' ? e.clientY / innerHeight : e.clientX / innerWidth);

  let lastMove = null;
  function checkEdge(e, leaving) {
    if (e.buttons) { clearTimeout(dwell); dwell = 0; } // đang kéo hay bôi đen thì không mở cạnh
    if (!e.isTrusted || cap || controlled || busy || e.buttons) return;
    if (gate) {
      if (leaving && gate.tried) return;
      const { side, at, tried } = gate;
      if (!tried && dist(side, e) <= (leaving ? 12 : 1)) {
        closeGate(); // đẩy tiếp qua cạnh
        armed = null;
      } else if (leaving) return;
      else if (dist(side, e) < REACH && Math.abs(along(side, e.clientX, e.clientY) - at) < HALF + 40) { overGate(e); return; }
      else closeGate();
    }
    if (armed && dist(armed, e) > 30) armed = null;
    for (const s of SIDES) {
      if (!edges[s] || s === armed || dist(s, e) > (leaving ? 12 : 1)) continue;
      if (NEED_SHIFT[s] && !e.shiftKey) continue;
      armed = s;
      clearTimeout(dwell);
      dwell = 0;
      go(s, ratioOf(s, e), e);
      return;
    }
    const near = leaving ? null : SIDES.find((s) => edges[s] && s !== armed && dist(s, e) < 48 && (!NEED_SHIFT[s] || e.shiftKey));
    if (!near) rested = false;
    // Dừng sát mép thì mở cạnh ra. Bỏ qua khi đang ở trên thanh cuộn.
    const page = document.documentElement;
    const still = near && !rested && dist(near, e) < 14 && e.clientX < page.clientWidth && e.clientY < page.clientHeight;
    if (!still) { clearTimeout(dwell); dwell = 0; }
    else dwell ||= setTimeout(() => {
      dwell = 0;
      if (!gate && !cap && !controlled && !busy && edges[near]) openGate(near, edges[near], lastMove);
    }, 450);
    lastMove = e;
    if (near) bulgeTo((1 - dist(near, e) / 48) * 18, near, along(near, e.clientX, e.clientY));
    else bulgeTo(0);
  }
  on(window, 'mousemove', (e) => checkEdge(e, false), true);
  on(document, 'mouseout', (e) => { if (!e.relatedTarget) checkEdge(e, true); }, true);

  async function go(side, ratio, at) {
    const target = edges[side];
    if (!target) return;
    busy = true;
    mount();
    try {
      await shade.requestPointerLock();
    } catch {
      openGate(side, target, at, true);
      return;
    } finally { busy = false; }
    begin(side, ratio, target);
  }

  // ---------- Máy chính: giữ chuột và đẩy sự kiện đi ----------
  function begin(side, ratio, target) {
    let port;
    try { port = chrome.runtime.connect({ name: 'capture' }); } catch {
      document.exitPointerLock();
      say('Extension updated. Reload this page.');
      return;
    }
    // x, y là tổng quãng đường từ lúc sang máy: mất một gói thì gói sau tự bù.
    cap = { port, side, at: ratio * along(side, innerWidth, innerHeight), entered: false, sid: Math.random(), seq: 0, x: 0, y: 0, wx: 0, wy: 0, moved: false, ts: performance.now(), raf: 0, timer: 0, mod: 0, prevFocus: document.activeElement };
    const mine = cap;
    bulgeTo(32, side, cap.at);
    port.onMessage.addListener((m) => {
      if (cap !== mine) return;
      if (m.t === 'entered') {
        cap.entered = true;
        bulgeTo(5); // vệt nhỏ ở lại cạnh, cho biết chuột đang ở phía nào
        clearTimeout(cap.wait);
        showGuide(target.name, side);
      } else end(m.reason);
    });
    port.onDisconnect.addListener(() => { if (cap === mine) end('Lost connection to the extension'); });
    port.postMessage({ t: 'enter', sid: cap.sid, cursor: myCursor, peer: target.id, side, ratio });
    shade.classList.add('hold');
    // Không để chuột bị khóa mãi khi máy kia im lặng.
    cap.wait = setTimeout(() => { if (cap === mine && !mine.entered) end(`${target.name} didn’t respond`); }, 8000);
    ime.value = '';
    ime.focus({ preventScroll: true });
  }

  // Hiện suốt lúc điều khiển, để luôn biết cách lấy lại chuột.
  function showGuide(name, side) {
    const div = (cls, ...kids) => {
      const n = document.createElement('div');
      n.className = cls;
      n.append(...kids);
      return n;
    };
    const esc = document.createElement('kbd');
    esc.textContent = 'Esc';
    const back = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[side];
    shade.replaceChildren(div('panel',
      div('to', `Controlling ${name}`),
      div('exit', 'Press ', esc, ' to exit'),
      div('alt', `or push the pointer back through the ${back} edge of that tab`),
    ));
    shade.classList.add('on');
    hush();
  }

  function end(reason) {
    if (!cap) return;
    const c = cap;
    cap = null;
    cancelAnimationFrame(c.raf);
    clearTimeout(c.timer);
    clearTimeout(c.wait);
    c.port.disconnect(); // offscreen sẽ báo máy kia thoát
    shade.classList.remove('hold', 'on');
    if (c.entered) bulgeTo(0, c.side, c.at, 32); else bulgeTo(0);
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
    mousedown(e) { commitIme(); post({ t: 'b', down: 1, button: e.button, n: e.detail, mod: modOf(e) }); },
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
    on(window, type, (e) => {
      if (!cap || !e.isTrusted) return;
      e.stopImmediatePropagation();
      // Bộ gõ (Telex...) đang xử lý phím này: để nó ghép chữ trong ô ẩn, gửi kết quả ở compositionend.
      if (type.startsWith('key') && (e.isComposing || e.keyCode === 229)) {
        // Phím di chuyển làm bộ gõ chốt chữ: nhớ lại để gửi ngay sau chữ đó.
        if (type === 'keydown' && /^(Tab|Arrow|Home|End|Page)/.test(e.key)) cap.navKey = { key: e.key, code: e.code, mod: modOf(e), at: e.timeStamp };
        return;
      }
      e.preventDefault();
      forward[type]?.(e);
    }, { capture: true, passive: false });
  }
  const VK = { Tab: 9, Enter: 13, Backspace: 8, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  const tapKey = (key, code = key, mod = 0) => {
    for (const down of [1, 0]) post({ t: 'k', down, key, code, vk: VK[key], mod });
  };
  // Chốt chữ đang ghép trước khi bấm chuột, để nó nằm đúng ô đang gõ.
  function commitIme() {
    if (!cap?.comp) return;
    post({ t: 'text', text: cap.comp });
    cap.comp = '';
    cap.skipEnd = true;
    ime.blur();
    ime.focus({ preventScroll: true });
    cap.skipEnd = false;
    ime.value = '';
  }
  ime.addEventListener('blur', () => setTimeout(() => { if (cap) ime.focus({ preventScroll: true }); }));
  for (const type of ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input']) {
    on(window, type, (e) => {
      if (!cap) return;
      e.stopImmediatePropagation();
      if (cap.skipEnd) return;
      if (type === 'compositionupdate' && e.data !== (cap.comp || '')) {
        cap.comp = e.data;
        post({ t: 'comp', text: e.data }); // hiện ngay chữ đang ghép ở máy kia
      } else if (type === 'compositionend') {
        post(e.data ? { t: 'text', text: e.data } : { t: 'comp', text: '' });
        cap.comp = '';
        const nav = cap.navKey;
        cap.navKey = null;
        if (nav && performance.now() - nav.at < 100) tapKey(nav.key, nav.code, nav.mod);
        setTimeout(() => { if (!cap?.comp) ime.value = ''; });
      } else if (type === 'input' && !e.isComposing) {
        // Không qua phím: bảng emoji, đọc chính tả, hoặc phím mà bộ gõ trả lại sau khi chốt chữ.
        if (e.inputType === 'insertText' && e.data) post({ t: 'text', text: e.data });
        else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') tapKey('Enter');
        else if (e.inputType === 'deleteContentBackward') tapKey('Backspace');
        ime.value = '';
      }
    }, true);
  }
  on(document, 'pointerlockchange', () => {
    if (cap && document.pointerLockElement !== host) end(); // Esc, đổi cửa sổ, v.v.
  });
  on(window, 'blur', (e) => { if (e.target === window) end(); });
  on(window, 'pagehide', () => end());

  // ---------- Máy phụ: con trỏ ảo ----------
  function showCursor(on) {
    controlled = on;
    closeMenu();
    closeGate();
    samples = []; lateness = [];
    cursor.style.display = on ? 'block' : 'none';
    if (on) raise(); else lower();
    drawStrips();
  }
  // Vẽ con trỏ theo kiểu máy điều khiển đã chọn, kèm nhãn tên máy đó (như Figma).
  let nameTag = null, tagW = 0, tagH = 0;
  function dress(v) {
    const look = clean(v), size = 26, [tx, ty] = shapes[look.shape].tip.map((n) => (n * size) / 24);
    const ptr = document.createElement('div');
    ptr.className = 'ptr';
    ptr.innerHTML = svg(look, size);
    ptr.style.cssText = `left:${-tx}px;top:${-ty}px;transform-origin:${tx}px ${ty}px`;
    cursor.replaceChildren(ptr);
    nameTag = null;
    if (!look.label) return;
    nameTag = document.createElement('div');
    nameTag.className = 'name';
    nameTag.textContent = v?.name || 'Other device';
    nameTag.style.background = look.color;
    nameTag.style.color = ink(look.color);
    cursor.append(nameTag);
    tagW = 0;
  }
  const moveCursor = (x, y, down) => {
    cursor.style.transform = `translate(${x}px,${y}px)`;
    cursor.classList.toggle('down', !!down);
    if (!nameTag) return;
    if (!tagW) { tagW = nameTag.offsetWidth; tagH = nameTag.offsetHeight; }
    // Sát mép phải hoặc đáy thì lật nhãn sang phía còn chỗ.
    nameTag.style.left = `${x + 20 + tagW > innerWidth - 4 ? -tagW - 8 : 20}px`;
    nameTag.style.top = `${y + 22 + tagH > innerHeight - 4 ? -tagH - 6 : 22}px`;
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
    if (m.op === 'cursor-show') { end(); dress(m.look); showCursor(true); reply({ w: innerWidth, h: innerHeight }); }
    else if (m.op === 'cursor-move') {
      onMove(m);
      // Trang có thể đã đổi cỡ trong lúc máy này còn đang gắn vào tab.
      if (m.fit) toBg({ op: 'view', w: innerWidth, h: innerHeight });
      const at = along(m.side, m.x, m.y);
      if (m.enter) {
        bulgeTo(0, m.side, at, 34);
        if (!calm.matches) cursor.firstElementChild?.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'ease-out' });
      } else if (m.push) bulgeTo(8 + m.push * 26, m.side, at);
      else if (bulge.goal) bulgeTo(0);
    } else if (m.op === 'notice') say(m.text);
    else if (m.op === 'menu') { if (controlled) openMenu(m); }
    else if (m.op === 'cursor-hide') { showCursor(false); bulgeTo(0); }
  });
  const toBg = (m) => chrome.runtime.sendMessage({ to: 'bg', ...m }).catch(() => null);
  on(window, 'resize', () => {
    drawStrips();
    if (controlled) toBg({ op: 'view', w: innerWidth, h: innerHeight });
  });

  // ---------- Khởi động ----------
  const setEdges = (v) => { edges = paused ? {} : v || {}; if (gate && !edges[gate.side]) closeGate(); mount(); drawStrips(); };
  const setMine = (v) => { myCursor = clean(v); drawMini(); };
  chrome.storage.local.get(['edges', 'cursor']).then((r) => { setEdges(r.edges); setMine(r.cursor); });
  chrome.storage.onChanged.addListener((c, area) => { if (area !== 'local') return; if (c.edges) setEdges(c.edges.newValue); if (c.cursor) setMine(c.cursor.newValue); });
  // Trang được Back/Forward khôi phục nguyên trạng thái cũ: hỏi lại xem còn bị điều khiển không.
  on(window, 'pageshow', async (e) => {
    if (!e.persisted) return;
    const p = await toBg({ op: 'hello' });
    if (p) dress(p.look);
    showCursor(!!p);
    if (p) { moveCursor(p.x, p.y); toBg({ op: 'view', w: innerWidth, h: innerHeight }); }
  });
  on(window, 'DOMContentLoaded', () => { mount(); drawStrips(); });
  on(window, 'load', drawStrips);
  // Trang vừa chuyển trong lúc bị điều khiển: vẽ lại con trỏ.
  toBg({ op: 'hello' }).then((p) => { if (p) { dress(p.look); showCursor(true); moveCursor(p.x, p.y); toBg({ op: 'view', w: innerWidth, h: innerHeight }); } });
})();
