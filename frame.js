// Runs in every frame. While this tab is being controlled, Chrome's own context menu must never open:
// the virtual pointer can't reach it, and an open one blocks all further input.
(() => {
  if (globalThis.__utcFrame?.()) return;
  globalThis.__utcFrame = () => !!chrome.runtime?.id; // false once an extension update has cut this copy off
  // Every listener goes through here, so a copy left over from before an update can be switched off.
  const life = new AbortController();
  const on = (target, type, fn, opt) => target.addEventListener(type, fn, { ...(typeof opt === 'object' ? opt : { capture: !!opt }), signal: life.signal });
  document.dispatchEvent(new Event('utc-new-frame'));
  on(document, 'utc-new-frame', () => { life.abort();  });
  // background.js also sets this flag directly, right before every right-click.
  globalThis.__utcControlled ??= false;
  const sync = () => chrome.runtime.sendMessage({ to: 'bg', op: 'hello' })
    .then((p) => { globalThis.__utcControlled = !!p; }).catch(() => {});
  chrome.runtime.onMessage.addListener((m) => { if (m.op === 'controlled') globalThis.__utcControlled = m.on; });
  sync();
  on(window, 'pageshow', (e) => { if (e.persisted) sync(); }); // restored by Back/Forward

  // First in line, so nothing the page does can let the native menu through.
  on(window, 'contextmenu', (e) => {
    if (!globalThis.__utcControlled || !e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const path = e.composedPath().filter((n) => n instanceof Element);
    const target = path[0];
    if (!target) return;
    // Offer the page a copy of the event. If it cancels it, it has a menu of its own.
    const copy = new PointerEvent('contextmenu', {
      bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
      clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
      button: e.button, buttons: e.buttons, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: true,
    });
    if (!target.dispatchEvent(copy)) return;

    const link = path.find((n) => n.matches('a[href],area[href]'));
    const image = path.find((n) => n.matches('img'));
    const field = path.find((n) => n.matches('input,textarea'));
    const editable = !!field && !field.disabled && !field.readOnly
      && (field.tagName === 'TEXTAREA' || !/^(button|checkbox|color|file|image|radio|range|reset|submit)$/.test(field.type));
    let selected = String(getSelection() || '').trim() !== '';
    try { if (editable) selected = field.selectionStart !== field.selectionEnd; } catch { /* no selection API on this type */ }
    chrome.runtime.sendMessage({
      to: 'bg', op: 'menu',
      link: link ? String(link.href?.baseVal ?? link.href) : '',
      image: image?.currentSrc || image?.src || '',
      editable: editable || path.some((n) => n.isContentEditable), selected,
    }).catch(() => {});
  }, true);
})();
