// Runs in every frame. While this tab is being controlled, Chrome's own context menu must never open:
// the virtual pointer can't reach it, and an open one blocks all further input.
(() => {
  if (globalThis.__utcFrame?.()) return;
  globalThis.__utcFrame = () => !!chrome.runtime?.id; // false once an extension update has cut this copy off
  // Every listener goes through here, so a copy left over from before an update can be switched off.
  const life = new AbortController();
  const listeners = [];
  const on = (target, type, fn, opt) => {
    listeners.push([target, type, fn, { ...(typeof opt === 'object' ? opt : { capture: !!opt }), signal: life.signal }]);
    target.addEventListener(...listeners.at(-1).slice(1));
  };
  document.dispatchEvent(new Event('utc-new-frame'));
  on(document, 'utc-new-frame', () => life.abort());
  // background.js also sets this flag directly, right before every right-click.
  globalThis.__utcControlled ??= false;
  const sync = () => chrome.runtime.sendMessage({ to: 'bg', op: 'hello' })
    .then((p) => { globalThis.__utcControlled = !!p; }).catch(() => {});
  chrome.runtime.onMessage.addListener((m) => { if (m.op === 'controlled') globalThis.__utcControlled = m.on; });
  sync();
  on(window, 'pageshow', (e) => { if (e.persisted) sync(); }); // restored by Back/Forward

  // ---------- Are we still first in line? ----------
  // Not when we arrived after the page's own scripts, or when document.write() wiped every listener.
  let late = document.readyState !== 'loading';
  let heard = false;
  on(window, 'utc-probe', () => { heard = true; }, true);
  const rearm = () => {
    if (life.signal.aborted) return;
    heard = false;
    window.dispatchEvent(new Event('utc-probe'));
    if (heard) return;
    late = true;
    for (const [target, ...rest] of listeners) target.addEventListener(...rest);
  };
  new MutationObserver(rearm).observe(document, { childList: true });

  let movedAt = 0, spot = null;
  on(window, 'pointermove', (e) => { if (e.isTrusted) { movedAt = Date.now(); spot = { x: e.clientX, y: e.clientY }; } }, { capture: true, passive: true });

  const deepest = (x, y) => {
    let n = document.elementFromPoint(x, y);
    for (let inner; (inner = n?.shadowRoot?.elementFromPoint(x, y)) && inner !== n;) n = inner;
    return n;
  };
  // Asked by background.js before each right-click: is a real one safe here?
  globalThis.__utcCheck = (x, y) => {
    globalThis.__utcControlled = true;
    rearm();
    globalThis.__utcCloseMenu?.(); // look at the page itself, not at a menu left open over it
    const hit = window === top ? deepest(x, y) : null;
    // Chrome hides its PDF viewer in a closed shadow root, so it has to be recognised by type.
    const viewer = document.contentType === 'application/pdf';
    return { late, movedAt, child: viewer || !!hit?.matches('iframe,frame,embed,object') };
  };
  // Used when it isn't: the page gets the event, but Chrome never sees a right-click.
  globalThis.__utcOpen = (x, y) => {
    const at = window === top ? { x, y } : spot;
    const target = at && deepest(at.x, at.y);
    if (!target) return false;
    const path = [];
    for (let n = target; n; n = n.parentNode ?? n.host) path.push(n);
    offer(target, path, { clientX: at.x, clientY: at.y, screenX: at.x + screenX, screenY: at.y + screenY, button: 2 });
    return true;
  };

  // ---------- What another device may not do here ----------
  // Chrome never copies from a hidden password, but "show password" turns it into an ordinary text field.
  const wasHidden = new WeakSet();
  new MutationObserver((list) => { for (const r of list) if (r.oldValue?.toLowerCase() === 'password') wasHidden.add(r.target); })
    .observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
  on(window, 'focusin', (e) => { const n = e.composedPath()[0]; if (n?.type === 'password') wasHidden.add(n); }, { capture: true, passive: true }); // inside shadow roots
  const isSecret = (n) => n instanceof Element && n.matches('input,textarea') && (n.type === 'password' || wasHidden.has(n)
    || /passw|passcode|passphrase|pwd|mat[-_ ]?khau/i.test(`${n.name} ${n.id} ${n.autocomplete}`));
  const block = (e, what) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    chrome.runtime.sendMessage({ to: 'bg', op: 'blocked', what }).catch(() => {});
  };
  // Dragging the text into another field would get around the copy rule.
  for (const type of ['copy', 'cut', 'dragstart']) {
    on(window, type, (e) => {
      const n = e.composedPath().find((x) => x instanceof Element);
      if (globalThis.__utcControlled && e.isTrusted && isSecret(n)) block(e, 'secret');
    }, true);
  }
  // background.js has Chrome refuse file dialogs. This also covers frames from other sites.
  on(window, 'click', (e) => {
    const n = e.composedPath()[0];
    if (globalThis.__utcControlled && n instanceof Element && n.matches('input[type=file]')) block(e, 'file');
  }, true);

  // Something was copied here by the virtual pointer or keyboard: the controlling device gets it too.
  // With nothing selected the clipboard doesn't change, unless the page fills it in itself.
  for (const type of ['copy', 'cut']) {
    on(window, type, (e) => {
      if (!globalThis.__utcControlled || !e.isTrusted) return;
      const field = e.composedPath()[0];
      let some = String(getSelection() || '') !== '';
      try { some ||= field.selectionStart !== field.selectionEnd; } catch { /* no selection API on this type */ }
      setTimeout(() => {
        if (some || e.defaultPrevented) chrome.runtime.sendMessage({ to: 'bg', op: 'copied' }).catch(() => {});
      });
    }, true);
  }

  // First in line, so nothing the page does can let the native menu through.
  on(window, 'contextmenu', (e) => {
    if (!globalThis.__utcControlled || !e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const path = e.composedPath();
    const target = path.find((n) => n instanceof Element);
    if (target) offer(target, path, e);
  }, true);

  // Offer the page a copy of the event. If it answers with a menu of its own, ours stays away.
  // Pages that only forbid right-clicking show nothing, so they get ours.
  function offer(target, nodes, e) {
    const path = nodes.filter((n) => n instanceof Element);
    const changed = new Set();
    const note = (list) => {
      for (const r of list) {
        if (r.type === 'attributes') changed.add(r.target);
        else for (const n of r.addedNodes) if (n instanceof Element) { changed.add(n); for (const c of [...n.querySelectorAll('*')].slice(0, 200)) changed.add(c); }
      }
    };
    const watch = new MutationObserver(note);
    watch.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open', 'aria-hidden', 'data-state'] });
    const allowed = target.dispatchEvent(new PointerEvent('contextmenu', {
      bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
      clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
      button: e.button, buttons: e.buttons, pointerId: e.pointerId, pointerType: e.pointerType || 'mouse', isPrimary: true,
    }));
    if (allowed) { watch.disconnect(); show(path); return; }
    setTimeout(() => {
      note(watch.takeRecords());
      watch.disconnect();
      if (![...changed].some((n) => isMenu(n, e.clientX, e.clientY))) show(path);
    }, 220);
  }

  // Something floating that just appeared right next to the pointer.
  function isMenu(n, x, y) {
    if (!n.isConnected || n === document.body || n === document.documentElement) return false;
    const r = n.getBoundingClientRect();
    if (r.width < 40 || r.height < 20 || r.width * r.height > innerWidth * innerHeight * 0.6) return false;
    if (x < r.left - 30 || x > r.right + 30 || y < r.top - 30 || y > r.bottom + 30) return false;
    if (!n.checkVisibility({ opacityProperty: false, visibilityProperty: true })) return false;
    for (let p = n; p && p !== document.body; p = p.parentElement ?? p.getRootNode().host) {
      if (/^(fixed|absolute)$/.test(getComputedStyle(p).position)) return true;
    }
    return false;
  }

  function show(path) {
    const link = path.find((n) => n.matches('a[href],area[href]'));
    const image = path.find((n) => n.matches('img'));
    const field = path.find((n) => n.matches('input,textarea'));
    const editable = !!field && !field.disabled && !field.readOnly
      && (field.tagName === 'TEXTAREA' || !/^(button|checkbox|color|file|image|radio|range|reset|submit)$/.test(field.type));
    let selected = String(getSelection() || '').trim() !== '';
    try { if (editable) selected = field.selectionStart !== field.selectionEnd; } catch { /* no selection API on this type */ }
    if (isSecret(field)) selected = false; // turns Cut and Copy off
    chrome.runtime.sendMessage({
      to: 'bg', op: 'menu',
      link: link ? String(link.href?.baseVal ?? link.href) : '',
      image: image?.currentSrc || image?.src || '',
      editable: editable || path.some((n) => n.isContentEditable), selected,
    }).catch(() => {});
  }
})();
