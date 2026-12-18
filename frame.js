// Runs in every frame. While this tab is being controlled, replaces Chrome's own context menu,
// which the virtual pointer can't reach, with the one drawn by content.js.
(() => {
  if (globalThis.__universalMouseFrame) return;
  globalThis.__universalMouseFrame = true;
  let controlled = false;
  chrome.runtime.onMessage.addListener((m) => { if (m.op === 'controlled') controlled = m.on; });
  chrome.runtime.sendMessage({ to: 'bg', op: 'hello' }).then((p) => { if (p) controlled = true; }).catch(() => {});

  // Bubble phase: if the page shows its own menu it has already called preventDefault by now.
  addEventListener('contextmenu', (e) => {
    if (!controlled || !e.isTrusted || e.defaultPrevented) return;
    e.preventDefault();
    const path = e.composedPath().filter((n) => n instanceof Element);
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
  });
})();
