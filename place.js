// Keeps your place when a tab moves between devices: how far the page is scrolled and where its video is.
// Injected by background.js, only into a tab being handed over or the one opened for it.
(() => {
  if (globalThis.__utcPlace) return;
  const clean = (n) => (n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160);

  // Some sites scroll a panel in the middle of the window instead of the page itself.
  function scroller() {
    for (let n = document.elementFromPoint(innerWidth / 2, innerHeight / 2); n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 40 && n.clientWidth * n.clientHeight > innerWidth * innerHeight * 0.4
        && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
    }
    return document.scrollingElement || document.documentElement;
  }
  const topOf = (s) => (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top);
  const floats = (n) => {
    for (; n; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return true;
    return false;
  };
  function video() {
    let best = null, size = 40000; // ignore thumbnails
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (!v.loop && Number.isFinite(v.duration) && r.width * r.height > size) { best = v; size = r.width * r.height; }
    }
    return best;
  }

  // The other window may be wider, so the same distance shows different text there. Remember the text
  // being read, and the distance only as a fallback.
  function read() {
    const out = {};
    const s = scroller(), max = s.scrollHeight - s.clientHeight;
    if (s.scrollTop > 40 && max > 0) {
      out.ratio = s.scrollTop / max;
      for (let y = 80; y < s.clientHeight * 0.8 && !out.text; y += 30) {
        const n = document.elementFromPoint(innerWidth / 2, topOf(s) + y);
        if (!n || n === s || !s.contains(n) || n.matches('input,textarea,select,[contenteditable],[contenteditable] *')) continue;
        const r = n.getBoundingClientRect(), text = clean(n);
        if (text.length < 20 || r.height > s.clientHeight * 0.9 || floats(n)) continue;
        Object.assign(out, { tag: n.tagName, text, y, part: (topOf(s) + y - r.top) / r.height });
      }
    }
    const v = video();
    if (v && v.currentTime > 5 && !v.ended) out.video = { time: v.currentTime, duration: v.duration };
    return out.ratio || out.video ? out : null;
  }

  // The page is still loading and moving about: keep correcting until it holds still.
  // Your first scroll, click or key press ends that, so it never pulls the page away from you.
  let running = null;
  const resume = (p) => (running ??= follow(p));
  function follow(p) {
    return new Promise((done) => {
      const stop = new AbortController();
      let scrolling = p.ratio > 0, seeking = p.video?.time > 0, calm = 0, loaded = 0;
      const began = Date.now();
      for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
        addEventListener(type, (e) => { if (e.isTrusted) scrolling = false; }, { capture: true, passive: true, signal: stop.signal });
      }
      const scroll = () => {
        if (document.readyState === 'complete') loaded ||= Date.now();
        const s = scroller(), max = s.scrollHeight - s.clientHeight, before = s.scrollTop;
        let best = null, off = Infinity;
        if (p.text) {
          // The same words can appear twice: take the place nearest to the old distance.
          for (const n of document.getElementsByTagName(p.tag)) {
            if (clean(n) !== p.text) continue;
            const r = n.getBoundingClientRect();
            const to = before + r.top + r.height * p.part - topOf(s) - p.y;
            if (r.height && Math.abs(to - p.ratio * max) < off) { best = to; off = Math.abs(to - p.ratio * max); }
          }
        }
        if (best === null && loaded && Date.now() - loaded > 1500) best = p.ratio * max;
        if (best === null) return;
        s.scrollTo({ top: best, behavior: 'instant' });
        calm = loaded && max > 0 && Math.abs(s.scrollTop - before) < 2 ? calm + 1 : 0;
        if (calm >= 5) scrolling = false;
      };
      const seek = () => {
        const v = video();
        // An ad plays in the same player, but its length is different.
        if (!v || Math.abs(v.duration - p.video.duration) > 2) return;
        if (v.currentTime < Math.min(10, p.video.time)) v.currentTime = p.video.time; // else the site resumed it itself
        seeking = false;
      };
      const timer = setInterval(() => {
        try { if (scrolling) scroll(); if (seeking) seek(); } catch { scrolling = seeking = false; }
        if ((scrolling && Date.now() - began < 20000) || (seeking && Date.now() - began < 60000)) return;
        clearInterval(timer);
        stop.abort();
        done(true);
      }, 200);
    });
  }
  globalThis.__utcPlace = { read, resume };
})();
