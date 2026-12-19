importScripts('cursors.js');

const OPP = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const isSide = (s) => Object.hasOwn(OPP, s);
const MIN = 60000;
const RECENT = 11 * MIN; // máy còn sống báo danh mỗi 5 phút
const VERSION = chrome.runtime.getManifest().version; // offscreen không gọi được getManifest
const PUSH = 28; // phải đẩy quá cạnh chừng này px mới quay về, tránh lỡ tay

// ---------- Trạng thái ----------
const getLocal = async () => ({
  layout: {}, trusted: {}, known: {}, allow: false, // chưa bật thì máy khác không điều khiển được
  ...(await chrome.storage.local.get(['layout', 'trusted', 'known', 'allow'])),
});
const setLocal = (o) => chrome.storage.local.set(o);

let mePromise;
function getMe() {
  return (mePromise ??= (async () => {
    const { me } = await chrome.storage.local.get('me');
    if (me) return me;
    const { os } = await chrome.runtime.getPlatformInfo();
    const id = crypto.randomUUID().slice(0, 13);
    const label = { mac: 'Mac', win: 'Windows', linux: 'Linux', cros: 'Chromebook' }[os] || os;
    const fresh = { id, os, name: `${label} ${id.slice(0, 4)}` };
    await setLocal({ me: fresh });
    return fresh;
  })());
}

// Chạy tuần tự các thao tác đọc-sửa-ghi.
const makeQueue = () => {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn);
    tail = run.catch((e) => console.warn('[universal-mouse]', e));
    return run;
  };
};
const stateQueue = makeQueue();
const inputQueue = makeQueue();

// ---------- Offscreen ----------
let creating;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= (async () => {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['WEB_RTC', 'CLIPBOARD'],
      justification: 'Keep the WebRTC connection between devices and share copied text over it',
    });
    await chrome.runtime.sendMessage({ to: 'off', op: 'init', me: await card() });
  })().finally(() => { creating = null; });
  await creating;
}
async function off(op, args = {}) {
  await ensureOffscreen();
  if (creating) await creating;
  const r = await chrome.runtime.sendMessage({ to: 'off', op, ...args });
  if (r?.error) throw new Error(r.error);
  return r?.result;
}
const sendPeer = (id, msg) => off('send', { id, msg });

// ---------- Tìm máy qua chrome.storage.sync ----------
async function announce(boot) {
  const me = await getMe();
  const key = `dev:${me.id}`;
  const old = (await chrome.storage.sync.get(key))[key];
  await chrome.storage.sync.set({
    [key]: { v: VERSION, name: me.name, os: me.os, seen: Date.now(), boot: boot || old?.boot || crypto.randomUUID() },
  });
}

async function listDevices() {
  const me = await getMe();
  const all = await chrome.storage.sync.get(null);
  return Object.entries(all)
    .filter(([k]) => k.startsWith('dev:') && k !== `dev:${me.id}`)
    .map(([k, v]) => ({ id: k.slice(4), ...v }));
}

// Máy có id nhỏ hơn luôn là bên tạo offer, để hai bên không gọi chồng nhau.
async function tryConnect(id, force) {
  const me = await getMe();
  if (me.id > id) return;
  const o = await off('offer', { id, force });
  if (o) await chrome.storage.sync.set({ [`sig:${me.id}:${id}`]: { type: 'offer', ...o } });
}

async function connectAll(force) {
  for (const d of await listDevices()) {
    if (Date.now() - d.seen < RECENT) await tryConnect(d.id, force);
  }
}

async function keepBeating() {
  if (!(await chrome.alarms.get('heartbeat'))) await chrome.alarms.create('heartbeat', { periodInMinutes: 5 });
}

// Nhịp 5 phút có thể mất sau khi Chrome khởi động lại. Kết nối cũng mất khi extension bị tắt rồi bật, hoặc khi offscreen bị đóng.
async function wake() {
  await keepBeating();
  if (!(await chrome.offscreen.hasDocument())) await start();
}

let starting;
const start = () => (starting ??= startUp().finally(() => { starting = null; }));
async function startUp() {
  await keepBeating();
  await setLocal({ edges: {} });
  // Bản cũ có bước chờ xác nhận; giờ nhận luôn.
  const { pending } = await chrome.storage.local.get('pending');
  for (const [id, side] of Object.entries(pending || {})) await place(id, side);
  await chrome.storage.local.remove('pending');
  await chrome.action.setBadgeText({ text: '' });
  await off('status');
  await announce(crypto.randomUUID());
  await connectAll(true);
  await forgetOld();
}

// Xóa dấu vết của các bản cài cũ. Máy chỉ tắt lâu ngày sẽ tự báo danh lại khi mở Chrome,
// còn vị trí và quyền của nó vẫn lưu ở storage.local.
async function forgetOld() {
  const open = await off('status');
  const old = (await listDevices()).filter((d) => !open.includes(d.id) && Date.now() - d.seen > 2 * 24 * 60 * MIN).map((d) => d.id);
  if (!old.length) return;
  const keys = Object.keys(await chrome.storage.sync.get(null));
  await chrome.storage.sync.remove(keys.filter((k) => k.split(':').slice(1).some((id) => old.includes(id))));
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync') return;
  const me = await getMe();
  for (const [key, { oldValue, newValue }] of Object.entries(changes)) {
    if (!newValue) continue;
    try {
      const [kind, from, to] = key.split(':');
      if (kind === 'dev' && from !== me.id) {
        if (Date.now() - newValue.seen < RECENT) await tryConnect(from, oldValue?.boot !== newValue.boot);
      } else if (kind === 'sig' && to === me.id) {
        if (newValue.type === 'offer') {
          const a = await off('accept', { id: from, nonce: newValue.nonce, sdp: newValue.sdp });
          await chrome.storage.sync.set({ [`sig:${me.id}:${from}`]: { type: 'answer', ...a } });
        } else {
          await off('answer', { id: from, nonce: newValue.nonce, sdp: newValue.sdp });
        }
      }
    } catch (e) { console.warn('[universal-mouse] signaling', e); }
  }
});

chrome.alarms.onAlarm.addListener(async () => {
  await wake();
  await announce();
  await connectAll(false);
  await refreshEdges();
  await forgetOld();
});
chrome.runtime.onStartup.addListener(start);
chrome.runtime.onInstalled.addListener(async () => {
  // Các tab mở sẵn chưa có content script.
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['cursors.js', 'content.js'] }).catch(() => {});
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['frame.js'] }).catch(() => {});
  }
  await start();
});

// ---------- Sắp xếp vị trí tab ----------
// `edges` là thứ duy nhất content script cần: cạnh nào đang dẫn sang máy nào.
// Luôn chạy trong stateQueue, để một lượt đọc cũ không ghi đè lên kết quả mới.
const refreshEdges = () => stateQueue(writeEdges);
async function writeEdges() {
  const { layout, trusted, known } = await getLocal();
  const open = await off('status');
  const devices = new Map((await listDevices()).map((d) => [d.id, d]));
  const edges = {};
  for (const [side, id] of Object.entries(layout)) {
    if (trusted[id] && open.includes(id)) {
      edges[side] = { id, name: known[id]?.name || devices.get(id)?.name || 'Other device' };
    }
  }
  await setLocal({ edges });
}

function place(id, side) {
  return stateQueue(async () => {
    const { layout, trusted } = await getLocal();
    for (const s of Object.keys(layout)) if (layout[s] === id || s === side) delete layout[s];
    if (side) { layout[side] = id; trusted[id] = true; } else delete trusted[id];
    await setLocal({ layout, trusted });
    await writeEdges();
  });
}

// ---------- Ghép bằng mã ----------
const pack = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))));
const unpack = (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0))));

// Những gì máy này tự giới thiệu với máy kia.
const card = async () => ({ ...(await getMe()), v: VERSION, allow: !!(await getLocal()).allow });
async function remember(id, name, os, v, allow) {
  await stateQueue(async () => {
    const { known } = await getLocal();
    known[id] = { name: String(name).slice(0, 40), os: String(os), v: v && String(v).slice(0, 20), allow: allow !== false };
    await setLocal({ known });
  });
}

// ---------- Lệnh từ popup ----------
const uiOps = {
  async state() {
    wake().catch((e) => console.warn('[universal-mouse] wake', e)); // không chờ: popup phải hiện ngay
    const me = await getMe();
    const { layout, trusted, known, allow } = await getLocal();
    const open = await off('status');
    const rtt = await off('rtt');
    const map = new Map(Object.entries(known).map(([id, k]) => [id, { id, ...k }]));
    for (const d of await listDevices()) map.set(d.id, { ...d, ...known[d.id] });
    return {
      me, allow,
      // Chỉ liệt kê máy đang nối, hoặc vừa rớt. Bản cài cũ ngừng báo danh (hoặc không ghi phiên bản) nên bị ẩn.
      peers: [...map.values()].filter((p) => p.id !== me.id
        && (open.includes(p.id) || (p.v && Date.now() - p.seen < RECENT))).map((p) => ({
        id: p.id, name: p.name, os: p.os, outdated: open.includes(p.id) && known[p.id]?.v !== VERSION,
        online: open.includes(p.id), blocked: known[p.id]?.allow === false, rtt: rtt[p.id] ?? null, trusted: !!trusted[p.id],
        side: Object.keys(layout).find((s) => layout[s] === p.id) || null,
      })),
    };
  },
  async rename({ name }) {
    const me = await getMe();
    me.name = String(name).trim().slice(0, 40) || me.name;
    await setLocal({ me });
    await off('init', { me: await card() });
    await announce();
  },
  async place({ id, side }) {
    if (side && !isSide(side)) throw new Error('Invalid position');
    await place(id, side);
    await sendPeer(id, side ? { t: 'layout', side: OPP[side] } : { t: 'unlink' });
  },
  async allow({ on }) {
    await setLocal({ allow: !!on });
    await off('init', { me: await card() }); // báo cho máy kia biết
    if (!on && rc) inputQueue(() => leave('Control was turned off there'));
  },
  async reconnect() { await announce(crypto.randomUUID()); await connectAll(true); },
  async sendTab({ id }) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await giveTab(id, tab);
  },
  async makeCode() {
    const o = await off('offer', { id: 'manual', force: true });
    return pack({ type: 'offer', ...o, from: await getMe() });
  },
  async useCode({ code }) {
    let c;
    try { c = unpack(code); } catch { throw new Error('That code isn’t valid'); }
    const me = await getMe();
    if (!c?.from?.id || !c.sdp || c.from.id === me.id) throw new Error('That code isn’t valid');
    await remember(c.from.id, c.from.name, c.from.os);
    if (c.type === 'offer') {
      const a = await off('accept', { id: c.from.id, nonce: c.nonce, sdp: c.sdp });
      return { reply: pack({ type: 'answer', ...a, from: me }) };
    }
    if (!(await off('rename', { from: 'manual', id: c.from.id }))) throw new Error('Code expired. Create a new one.');
    if (!(await off('answer', { id: c.from.id, nonce: c.nonce, sdp: c.sdp }))) throw new Error('Code doesn’t match. Create a new one.');
    return {};
  },
};

// ---------- Máy này đang bị điều khiển ----------
let rc = null; // {peer, tabId, x, y, w, h, back, buttons, held, swap, mac}
let detachTimer;
const attached = new Set();
const cdp = (method, params) => chrome.debugger.sendCommand({ tabId: rc.tabId }, method, params);
const num = (v, max = 1e5) => (Number.isFinite(v) ? Math.max(-max, Math.min(max, v)) : 0);

// Máy khác không được mở file của máy này. Chrome chặn mọi hộp thoại chọn file, kể cả khi trang tự mở bằng script.
// Chỉ chặn trong lúc bị điều khiển, để người ngồi ở đây vẫn chọn file được như thường.
// Khung nhúng từ trang khác chạy ở tiến trình riêng, nên phải gắn vào từng khung (Chrome 125 trở lên).
const noFiles = new Set(); // tab đang chặn mở file
const guardFiles = (target, enabled) => Promise.all([
  ['Page.enable'],
  ['Page.setInterceptFileChooserDialog', { enabled, ...(enabled && { cancel: true }) }],
  ['Target.setAutoAttach', { autoAttach: enabled, waitForDebuggerOnStart: false, flatten: true }],
].map(([method, params]) => chrome.debugger.sendCommand(target, method, params)
  .catch((e) => enabled && console.warn('[universal-mouse] files', method, e))));
const tell = (text) => rc && chrome.tabs.sendMessage(rc.tabId, { op: 'notice', text }, { frameId: 0 }).catch(() => {});
const BLOCKED = { file: 'Files can’t be opened from another device', secret: 'Passwords can’t be copied from another device' };
chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe' && noFiles.has(tabId)) guardFiles({ tabId, sessionId: params.sessionId }, true);
  if (method === 'Page.fileChooserOpened' && rc?.tabId === tabId) tell(BLOCKED.file);
});

async function takeTab(tabId, look) {
  clearTimeout(detachTimer);
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3').catch(async () => {
      // Có thể còn gắn từ trước khi service worker khởi động lại.
      await chrome.debugger.detach({ tabId });
      await chrome.debugger.attach({ tabId }, '1.3');
    });
    attached.add(tabId);
  }
  await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  noFiles.add(tabId);
  await atMost(1000, guardFiles({ tabId }, true));
  const show = () => chrome.tabs.sendMessage(tabId, { op: 'cursor-show', look }, { frameId: 0 });
  let view;
  try { view = await show(); } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['cursors.js', 'content.js'] });
    view = await show();
  }
  await atMost(1000, blockNativeMenu(tabId));
  return view;
}
const hideCursor = (tabId) => {
  noFiles.delete(tabId);
  if (attached.has(tabId)) guardFiles({ tabId }, false);
  chrome.tabs.sendMessage(tabId, { op: 'cursor-hide' }, { frameId: 0 }).catch(() => {});
  chrome.tabs.sendMessage(tabId, { op: 'controlled', on: false }).catch(() => {});
};
const detachAll = () => {
  for (const tabId of attached) chrome.debugger.detach({ tabId }).catch(() => {});
  attached.clear();
};
const drawCursor = (extra) =>
  chrome.tabs.sendMessage(rc.tabId, { op: 'cursor-move', x: rc.x, y: rc.y, down: rc.buttons > 0, side: rc.back, push: Math.min(1, rc.push / PUSH), ...extra }, { frameId: 0 }).catch(() => {});

async function enter(peer, m) {
  const { trusted, allow } = await getLocal();
  const refuse = (reason) => sendPeer(peer, { t: 'refused', reason });
  if (!allow) return refuse('Turn on “Allow control” on the other device');
  if (!trusted[peer]) return refuse('The devices are no longer paired');
  if (!isSide(m.side)) return;
  if (rc) await release();
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) return refuse('No Chrome window is open there');
  const { known } = await getLocal();
  const look = { ...UTC_CURSORS.clean(m.cursor), name: String(m.name || known[peer]?.name || '').slice(0, 40) };
  let view;
  try {
    await chrome.windows.update(tab.windowId, { focused: true });
    view = await within(5000, takeTab(tab.id, look)); // trang bị treo sẽ không bao giờ trả lời
  } catch (e) {
    console.warn('[universal-mouse] attach', e);
    hideCursor(tab.id);
    detachAll();
    return refuse('The tab open there can’t be controlled');
  }
  const { os } = await getMe();
  const back = OPP[m.side];
  const r = Math.max(0, Math.min(1, num(m.ratio)));
  rc = {
    peer, look, sid: m.sid, seq: 0, tx: 0, ty: 0, nextMove: null, leaving: false, push: 0, tabId: tab.id, w: view.w, h: view.h, back, buttons: 0, held: new Map(),
    mac: os === 'mac', swap: (os === 'mac') !== (m.os === 'mac'),
    x: { left: 2, right: view.w - 2 }[back] ?? r * view.w,
    y: { top: 2, bottom: view.h - 2 }[back] ?? r * view.h,
  };
  await drawCursor({ enter: true, fit: true });
  await sendPeer(peer, { t: 'entered' });
}

// Nhả mọi nút/phím còn giữ rồi ẩn con trỏ ảo. Giữ debugger thêm 20s để trang không bị giật vì thanh cảnh báo.
async function release() {
  if (!rc) return;
  const s = rc;
  const todo = [];
  if (s.comp) todo.push(['Input.insertText', { text: s.comp }]);
  for (const k of s.held.values()) todo.push(['Input.dispatchKeyEvent', { ...k, type: 'keyUp' }]);
  for (const [button, bit] of [['left', 1], ['right', 2], ['middle', 4]]) {
    if (s.buttons & bit) todo.push(['Input.dispatchMouseEvent', { type: 'mouseReleased', x: s.x, y: s.y, button, clickCount: 1 }]);
  }
  // Gửi hết một lượt (Chrome giữ đúng thứ tự) và không chờ trang bị treo.
  await atMost(2500, Promise.allSettled(todo.map(([method, params]) => cdp(method, params))));
  hideCursor(s.tabId);
  rc = null;
  clearTimeout(detachTimer);
  detachTimer = setTimeout(detachAll, 20000);
}

async function leave(reason) {
  const peer = rc?.peer;
  await release();
  if (peer) await sendPeer(peer, { t: 'leave', reason });
}

// Khung nhìn đổi cỡ, thường vì thanh cảnh báo debugger vừa hiện ra. Giữ con trỏ trong trang,
// nếu không lần di chuột kế tiếp bị tính là đẩy qua cạnh và điều khiển kết thúc ngay.
function resizeView(w, h) {
  if (!(w > 0 && h > 0)) return;
  Object.assign(rc, { w, h, x: Math.min(rc.x, w - 1), y: Math.min(rc.y, h - 1) });
  drawCursor();
}

function mods(m) {
  let v = num(m, 15);
  if (rc.swap) v = (v & 9) | (v & 2 ? 4 : 0) | (v & 4 ? 2 : 0); // Ctrl <-> Cmd
  return v;
}

// Chạy ngay khi gói tin tới, không chờ trang web: cập nhật vị trí và vẽ con trỏ.
function track(m) {
  if (m.seq > rc.seq) {
    rc.seq = m.seq;
    // Tổng quãng đường cộng dồn suốt phiên, nên giới hạn phải rất lớn.
    const tx = num(m.x, 1e12), ty = num(m.y, 1e12);
    const x = rc.x + tx - rc.tx, y = rc.y + ty - rc.ty;
    rc.tx = tx; rc.ty = ty;
    const over = { left: -x, right: x - rc.w + 1, top: -y, bottom: y - rc.h + 1 }[rc.back];
    if (rc.buttons || over < -3) rc.push = 0;
    else if (over > 0) rc.push += over;
    if (rc.push >= PUSH) {
      rc.leaving = true;
      sendPeer(rc.peer, { t: 'leave' }).catch(() => {}); // trả chuột ngay, không chờ trang
      inputQueue(release);
      return;
    }
    rc.x = Math.max(0, Math.min(rc.w - 1, x));
    rc.y = Math.max(0, Math.min(rc.h - 1, y));
    drawCursor({ ts: m.ts, sure: m.sure });
  }
}

// Trang chậm thì các lần di chuột được gộp vào lần đang chờ, không xếp thành hàng dài.
function queueMove(m) {
  const at = { x: rc.x, y: rc.y, buttons: rc.buttons, modifiers: mods(m.mod) };
  if (rc.nextMove) { Object.assign(rc.nextMove, at); return; }
  rc.nextMove = at;
  const s = rc;
  inputQueue(async () => {
    if (s.nextMove === at) s.nextMove = null;
    if (rc !== s) return;
    await guarded(() => cdp('Input.dispatchMouseEvent', {
      ...at, type: 'mouseMoved',
      button: at.buttons & 1 ? 'left' : at.buttons & 2 ? 'right' : at.buttons & 4 ? 'middle' : 'none',
    }));
  });
}

// Không bao giờ chờ một lệnh quá lâu: trang đang chuyển hoặc bị treo có thể không trả lời,
// và một lệnh kẹt sẽ làm mọi cú bấm sau đó mất tác dụng.
const within = (ms, promise) => Promise.race([promise, new Promise((_, fail) => setTimeout(() => fail(new Error('Timed out')), ms))]);
const atMost = (ms, promise) => Promise.race([promise, new Promise((done) => setTimeout(done, ms))]);

// Bật cờ chặn menu gốc ở mọi frame, kể cả frame vừa được trang tạo thêm.
async function blockNativeMenu(tabId) {
  const target = { tabId, allFrames: true };
  await chrome.scripting.executeScript({ target, files: ['frame.js'], injectImmediately: true }).catch(() => {});
  await chrome.scripting.executeScript({ target, injectImmediately: true, func: () => { globalThis.__utcControlled = true; } }).catch(() => {});
}

// Bấm phải thật chỉ an toàn khi mình nhận được sự kiện trước trang. Trả về true nếu đã tự mở menu thay cho Chrome.
async function openedOurselves({ x, y }) {
  const { tabId } = rc;
  const run = (target, func, args) => within(1000, chrome.scripting.executeScript({ target: { tabId, ...target }, injectImmediately: true, func, args }));
  let frames = [];
  try {
    await atMost(1000, blockNativeMenu(tabId));
    frames = await run({ allFrames: true }, (x, y) => globalThis.__utcCheck?.(x, y), [x, y]);
  } catch { /* trang không trả lời: coi như không an toàn */ }
  const top = frames.find((f) => f.frameId === 0)?.result;
  let hit = top && { id: 0, ...top };
  if (top?.child) { // con trỏ đang ở trên một khung con: khung nào vừa thấy chuột sau cùng
    const last = frames.filter((f) => f.frameId !== 0 && f.result).sort((a, b) => b.result.movedAt - a.result.movedAt)[0];
    hit = last && last.result.movedAt > 0 && last.result.movedAt >= top.movedAt ? { id: last.frameId, ...last.result } : null;
  }
  if (hit && !hit.late) return false;
  const shown = hit && await run({ frameIds: [hit.id] }, (x, y) => globalThis.__utcOpen(x, y), [x, y]).then((r) => r[0]?.result, () => false);
  if (!shown) await openMenu({});
  return true;
}

async function guarded(fn, ms = 2500) {
  try { await atMost(ms, fn()); } catch (e) {
    console.warn('[universal-mouse] input', e);
    if (rc && !rc.switching && !attached.has(rc.tabId)) await leave('Lost control of the other tab');
  }
}

function onInput(id, m) {
  if (m.t === 'exit') { inputQueue(() => (rc?.peer === id ? release() : undefined)); return; }
  // Gói tới trước khi enter xong: xếp sau enter. Gói di chuột thì bỏ, vì gói sau mang tổng quãng đường.
  if (!rc || rc.sid !== m.sid) {
    if (m.t !== 'm' || m.sure) inputQueue(() => { if (rc?.peer === id && rc.sid === m.sid) onInput(id, m); });
    return;
  }
  if (rc.peer !== id || rc.leaving) return;
  const fresh = m.seq > rc.seq && (m.x !== rc.tx || m.y !== rc.ty);
  track(m);
  if (rc.leaving || rc.switching) return; // đang chuyển tab: chỉ nhớ vị trí, không bấm vào đâu cả
  if (m.t === 'm') { if (fresh) queueMove(m); return; }
  rc.nextMove = null; // các lần di chuột sau không được nhảy lên trước sự kiện này
  const s = rc;
  const run = input[m.t](m);
  if (run) inputQueue(() => (rc === s ? guarded(run) : undefined));
}

// Mỗi hàm chốt vị trí/trạng thái ngay lúc gói tới, rồi trả về việc cần làm khi tới lượt.
const input = {
  b(m) {
    const button = ['left', 'middle', 'right'][m.button];
    if (!button) return null;
    const bit = [1, 4, 2][m.button];
    rc.buttons = m.down ? rc.buttons | bit : rc.buttons & ~bit;
    drawCursor({ ts: m.ts, snap: true });
    const ev = {
      type: m.down ? 'mousePressed' : 'mouseReleased', x: rc.x, y: rc.y, button,
      buttons: rc.buttons, modifiers: mods(m.mod), clickCount: Math.max(1, Math.min(3, num(m.n))),
    };
    // Trên macOS, Ctrl + bấm trái cũng là bấm phải.
    const opensMenu = m.down && (button === 'right' || (button === 'left' && rc.mac && ev.modifiers & 2));
    return async () => {
      if (opensMenu && await openedOurselves(ev)) {
        rc.eaten = button; // Chrome không thấy lần bấm này, nên cũng không được thấy lần nhả
        rc.buttons &= ~bit;
        return;
      }
      if (!m.down && rc.eaten === button) { rc.eaten = null; return; }
      await cdp('Input.dispatchMouseEvent', ev);
    };
  },
  w(m) {
    const ev = { type: 'mouseWheel', x: rc.x, y: rc.y, deltaX: num(m.wx), deltaY: num(m.wy), modifiers: mods(m.mod) };
    // Không chờ trang cuộn xong, nếu không các sự kiện sau sẽ bị dồn lại.
    return () => { cdp('Input.dispatchMouseEvent', ev).catch(() => {}); };
  },
  k: (m) => () => pressKey(m),
  // Paste ở máy chính: nội dung đi kèm luôn, chép vào clipboard máy này rồi dán như thường.
  paste(m) {
    return async () => {
      await takeClip(m);
      await editKey('v', num(m.mod, 15) & 8);
    };
  },
  text(m) {
    rc.comp = '';
    return () => cdp('Input.insertText', { text: String(m.text).slice(0, 2000) });
  },
  // Chữ đang ghép của bộ gõ: hiện tạm, sẽ được `text` thay bằng bản chốt.
  comp(m) {
    const text = String(m.text).slice(0, 2000);
    rc.comp = text;
    return () => cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  },
};

async function pressKey(m) {
  let key = String(m.key).slice(0, 32), code = String(m.code).slice(0, 32), vk = num(m.vk);
  if (rc.swap && (key === 'Meta' || key === 'Control')) {
    const toMeta = key === 'Control';
    key = toMeta ? 'Meta' : 'Control';
    code = key + (code.endsWith('Right') ? 'Right' : 'Left');
    vk = toMeta ? 91 : 17;
  }
  const modifiers = mods(m.mod);
  const k = { key, code, windowsVirtualKeyCode: vk, modifiers };
  if (!m.down) {
    rc.held.delete(code);
    return cdp('Input.dispatchKeyEvent', { ...k, type: 'keyUp' });
  }
  const shortcut = modifiers & 6 && !(modifiers & 1); // Ctrl+Alt (AltGr) vẫn là gõ chữ
  const text = key === 'Enter' ? '\r' : [...key].length === 1 && !shortcut ? key : '';
  const commands = rc.mac && modifiers & 4
    ? { a: ['selectAll'], c: ['copy'], x: ['cut'], v: ['paste'], z: [modifiers & 8 ? 'redo' : 'undo'] }[key.toLowerCase()]
    : undefined;
  rc.held.set(code, k);
  await cdp('Input.dispatchKeyEvent', {
    ...k, type: text ? 'keyDown' : 'rawKeyDown', autoRepeat: !!m.repeat,
    ...(text && { text, unmodifiedText: text }), ...(commands && { commands }),
  });
}

async function onRemote(id, m) {
  if (m.t === 'enter') return inputQueue(() => enter(id, m));
  if (m.t === 'm' || m.t === 'exit' || Object.hasOwn(input, m.t)) return onInput(id, m);
  if (m.t === 'clip-is') { if (gotClip?.peer === id) gotClip.done(m); return; }
  if (m.t === 'hello') { await remember(id, m.name, m.os, m.v, m.allow); return refreshEdges(); }
  if (m.t === 'layout' && isSide(m.side)) return place(id, m.side);
  if (m.t === 'unlink') return place(id, null);
  if (m.t === 'tab') return sendPeer(id, { t: 'answer', id: m.id, ok: await openTabFor(id, m.url, m.place) });
  if (m.t === 'want-tab') return sendPeer(id, { t: 'answer', id: m.id, ...(await currentTabFor(id)) });
  if (m.t === 'answer' && asked.get(m.id)?.peer === id) asked.get(m.id).done(m);
}

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  attached.delete(tabId);
  if (rc?.tabId === tabId) {
    if (reason === 'canceled_by_user') { inputQueue(() => leave('Control was cancelled there')); return; }
    rc.switching = true;
    inputQueue(() => comeBack(tabId));
  }
});

// Click mở tab mới hoặc đổi tab: con trỏ đi theo tab đang hiện.
chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (!rc || rc.tabId === tabId || rc.switching) return;
  inputQueue(() => followTo(tabId));
});

// Đưa con trỏ ảo sang tab khác. Gắn vào tab mới xong mới rời tab cũ.
async function moveTo(tabId) {
  const old = rc.tabId;
  const view = await takeTab(tabId, rc.look);
  if (!rc) return;
  Object.assign(rc, { tabId, w: view.w, h: view.h, buttons: 0, menu: null, comp: '', nextMove: null });
  rc.x = Math.min(rc.x, view.w - 1);
  rc.y = Math.min(rc.y, view.h - 1);
  rc.held.clear();
  await drawCursor({ fit: true });
  if (old !== tabId) letGo(old);
}

function letGo(tabId) {
  hideCursor(tabId);
  if (attached.delete(tabId)) chrome.debugger.detach({ tabId }).catch(() => {});
}

// Chrome tự ngắt khi trang chuyển sang file PDF (hoặc nhúng PDF) dù tab vẫn còn: gắn lại.
async function comeBack(tabId) {
  const s = rc;
  if (!s || s.tabId !== tabId) return;
  try {
    for (let i = 0; i < 4; i++) {
      if (!(await chrome.tabs.get(tabId).catch(() => null))) break;
      try { await within(3000, moveTo(tabId)); return; } catch { await new Promise((done) => setTimeout(done, 300)); }
      if (rc !== s) return;
    }
    if (rc === s) await leave('The other tab can’t be controlled');
  } finally { s.switching = false; }
}

// Tab đổi do bấm link mở tab mới, hoặc do người ngồi ở máy này.
async function followTo(tabId) {
  if (!rc || rc.tabId === tabId || rc.switching) return;
  const s = rc;
  rc.switching = true;
  try { await within(6000, moveTo(tabId)); } catch {
    letGo(tabId);
    if (rc === s) await leave('The tab open there can’t be controlled');
  } finally { s.switching = false; }
}

// ---------- Menu chuột phải của con trỏ ảo ----------
const isWeb = (url) => /^https?:/.test(url || '');
// Các tab khác cùng cửa sổ, theo thứ tự sẽ gặp khi đi về hướng `step`.
async function otherTabs(step) {
  const cur = await chrome.tabs.get(rc.tabId);
  const tabs = (await chrome.tabs.query({ windowId: cur.windowId })).filter((t) => t.id === cur.id || isWeb(t.url || t.pendingUrl));
  const i = tabs.findIndex((t) => t.id === cur.id);
  return tabs.slice(1).map((_, k) => tabs[(i + step * (k + 1) + tabs.length * 2) % tabs.length]);
}

// Chuyển sang tab gần nhất điều khiển được. Thử trước khi chuyển, để không bao giờ dừng ở tab mà chuột ảo không dùng được.
async function switchTab(step, closeOld) {
  const s = rc, from = rc.tabId;
  rc.switching = true;
  try {
    for (const t of await otherTabs(step)) {
      try {
        // Tab đang ngủ chỉ tải lại khi được mở ra.
        if (t.discarded || t.status === 'unloaded') {
          await chrome.tabs.update(t.id, { active: true });
          await untilLoaded(t.id);
        }
        await within(3000, takeTab(t.id, s.look));
        await chrome.tabs.update(t.id, { active: true });
        await within(3000, moveTo(t.id));
        if (closeOld) await chrome.tabs.remove(from);
        return;
      } catch (e) {
        console.warn('[universal-mouse] skip tab', t.id, e);
        if (rc !== s) return;
        if (t.id !== rc.tabId) letGo(t.id);
      }
    }
    // Không có tab nào dùng được: ở lại tab cũ.
    await chrome.tabs.update(from, { active: true });
    chrome.tabs.sendMessage(from, { op: 'notice', text: 'No other tab can be controlled' }, { frameId: 0 }).catch(() => {});
  } finally { s.switching = false; }
}

async function untilLoaded(tabId) {
  for (let i = 0; i < 40; i++) {
    const t = await chrome.tabs.get(tabId);
    if (!t.discarded && t.status === 'complete') return;
    await new Promise((done) => setTimeout(done, 200));
  }
}

async function openMenu(m) {
  const s = rc;
  const { known } = await getLocal();
  const { currentIndex: at, entries } = await cdp('Page.getNavigationHistory');
  const others = await otherTabs(1);
  if (rc !== s) return;
  rc.menu = { link: isWeb(m.link) ? m.link : '', image: isWeb(m.image) ? m.image : '' };
  await chrome.tabs.sendMessage(rc.tabId, {
    op: 'menu', x: rc.x, y: rc.y, ...rc.menu, editable: !!m.editable, selected: !!m.selected,
    back: at > 0, forward: at < entries.length - 1, tabs: others.length > 0, peer: known[rc.peer]?.name || 'Other device',
  }, { frameId: 0 });
}

// ---------- Clipboard dùng chung ----------
const sameText = (a, b) => a?.replace(/\r\n/g, '\n') === b?.replace(/\r\n/g, '\n');
// rc.clip: chữ mà hai máy đang cùng có. rc.ownClip: máy này vừa copy thứ không phải chữ (như ảnh), nó mới hơn clipboard máy chính.
async function takeClip({ text, html }) {
  if (typeof text !== 'string' || !text) return;
  if (rc.ownClip && rc.clip == null) rc.clip = text;
  if (sameText(text, rc.clip)) return; // giữ bản gốc ở đây, còn đủ định dạng
  if (await off('writeClip', { text, html: typeof html === 'string' ? html : '' })) Object.assign(rc, { clip: text, ownClip: false });
}

// Vừa copy trong trang đang bị điều khiển: gửi cho máy chính.
async function shareClip() {
  const s = rc;
  await new Promise((done) => setTimeout(done, 30)); // Chrome ghi clipboard ngay sau sự kiện copy
  const clip = await off('readClip');
  if (rc === s) Object.assign(s, clip.text ? { clip: clip.text, ownClip: false } : { clip: null, ownClip: true });
  if (clip.text) await sendPeer(s.peer, { t: 'clip', ...clip });
}

// Paste từ menu: hỏi máy chính đang có gì trong clipboard.
let gotClip = null;
async function askClip() {
  const { peer } = rc;
  const answer = new Promise((done) => { gotClip = { peer, done }; });
  await sendPeer(peer, { t: 'want-clip' });
  const clip = await atMost(1200, answer);
  gotClip = null;
  if (clip && rc) await takeClip(clip);
}

async function editKey(key, shift = 0) {
  const k = { key, code: `Key${key.toUpperCase()}`, vk: key.toUpperCase().charCodeAt(0), mod: (rc.mac !== rc.swap ? 4 : 2) | shift };
  await pressKey({ ...k, down: 1 });
  await pressKey({ ...k, down: 0 });
}

const EDIT = { cut: 'x', copy: 'c', paste: 'v', all: 'a' };
async function menuAction(act) {
  const { tabId, menu } = rc;
  const open = async (url) => {
    const cur = await chrome.tabs.get(tabId);
    if (url) await chrome.tabs.create({ url, active: false, index: cur.index + 1, openerTabId: tabId });
  };
  if (Object.hasOwn(EDIT, act)) {
    if (act === 'paste') await askClip();
    return editKey(EDIT[act]);
  }
  switch (act) {
    case 'back': return chrome.tabs.goBack(tabId);
    case 'forward': return chrome.tabs.goForward(tabId);
    case 'reload': return chrome.tabs.reload(tabId);
    case 'open-link': return open(menu?.link);
    case 'open-image': return open(menu?.image);
    case 'send-link': return menu?.link && sendPeer(rc.peer, { t: 'tab', url: menu.link });
    case 'send-page': {
      const { peer } = rc;
      const { url } = await chrome.tabs.get(tabId);
      return isWeb(url) && sendPeer(peer, { t: 'tab', url, place: await placeIn(tabId) });
    }
    case 'prev-tab': return switchTab(-1);
    case 'next-tab': return switchTab(1);
    case 'close-tab': return switchTab(1, true);
  }
}

// ---------- Chuyển tab giữa hai máy ----------
const asked = new Map(); // id câu hỏi -> {peer, done}
async function ask(peer, msg) {
  const id = crypto.randomUUID();
  const answer = new Promise((done) => asked.set(id, { peer, done }));
  try {
    if (!(await sendPeer(peer, { ...msg, id }))) throw new Error('Other device not connected');
    const r = await atMost(4000, answer);
    if (!r) throw new Error('Other device didn’t respond');
    return r;
  } finally { asked.delete(id); }
}

// Xong nghĩa là máy kia báo đã mở được trang.
async function giveTab(peer, tab) {
  const url = tab?.url;
  if (!isWeb(url)) throw new Error('This tab can’t be sent');
  if (!(await ask(peer, { t: 'tab', url, place: await placeIn(tab.id) })).ok) throw new Error('The other device isn’t accepting tabs');
}

// Các mục trong menu ⋯ ở cạnh trang. `tab` là tab đã gửi yêu cầu, không tin nội dung tin nhắn.
async function edgeTab(kind, peer, tab) {
  const { trusted } = await getLocal();
  if (!trusted[peer]) throw new Error('The devices are no longer paired');
  if (kind === 'get') {
    const { url, place } = await ask(peer, { t: 'want-tab' });
    if (!isWeb(url)) throw new Error('That tab can’t be opened here');
    await openAt({ url, windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id }, place);
    return;
  }
  await giveTab(peer, tab);
  if (kind !== 'move') return;
  // Đóng tab cuối cùng sẽ đóng luôn cửa sổ, nên để lại một tab trống.
  if ((await chrome.tabs.query({ windowId: tab.windowId })).length === 1) await chrome.tabs.create({ windowId: tab.windowId });
  await chrome.tabs.remove(tab.id);
}

async function openTabFor(peer, url, place) {
  const { trusted, allow } = await getLocal();
  if (!trusted[peer] || !allow || !isWeb(url)) return false;
  return openAt({ url }, place).then(() => true, () => false);
}
async function currentTabFor(peer) {
  const { trusted, allow } = await getLocal();
  if (!trusted[peer] || !allow) return { url: '' };
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab && !tab.incognito && isWeb(tab.url) ? { url: tab.url, place: await placeIn(tab.id) } : { url: '' };
}

// Chỗ đang xem: vị trí cuộn và thời điểm của video (xem place.js). Không đọc được thì chỉ chuyển địa chỉ.
const inPage = async (tabId, func, args = []) => {
  const target = { tabId };
  await chrome.scripting.executeScript({ target, files: ['place.js'], injectImmediately: true });
  const [r] = await chrome.scripting.executeScript({ target, func, args, injectImmediately: true });
  return r?.result;
};
const placeIn = (tabId) => within(800, inPage(tabId, () => globalThis.__utcPlace.read())).catch(() => null);
const arriving = new Map(); // tab vừa mở cho một trang được chuyển tới -> chỗ đang xem
async function openAt(options, place) {
  const tab = await chrome.tabs.create(options);
  if (place && typeof place === 'object') {
    arriving.set(tab.id, place);
    setTimeout(() => arriving.delete(tab.id), 60000);
    resumeIn(tab.id); // phòng khi trang đã báo `hello` trước khi tới đây
  }
  return tab;
}
// Gọi mỗi khi tab có trang mới, nên vẫn đúng khi địa chỉ chuyển hướng.
async function resumeIn(tabId) {
  if (!arriving.has(tabId)) return;
  try {
    if (!isWeb((await chrome.tabs.get(tabId)).url)) return;
    if (await inPage(tabId, (p) => globalThis.__utcPlace.resume(p), [arriving.get(tabId)])) arriving.delete(tabId);
  } catch { /* trang vừa bị thay bằng trang khác: trang đó sẽ gọi lại */ }
}

// ---------- Định tuyến ----------
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.to !== 'bg') return;
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) {
    // Từ content script: chỉ nhận thông tin khung nhìn của tab đang bị điều khiển.
    if (m.op === 'edge-tab' && sender.tab && sender.frameId === 0) {
      edgeTab(m.kind, m.id, sender.tab).then(() => reply({ ok: true }), (e) => reply({ error: e.message }));
      return true;
    }
    if (m.op === 'hello' && sender.tab && sender.frameId === 0) resumeIn(sender.tab.id);
    if (!sender.tab || rc?.tabId !== sender.tab.id) { reply(null); return; }
    if (m.op === 'menu') { inputQueue(() => rc?.tabId === sender.tab.id && guarded(() => openMenu(m))); return; }
    if (m.op === 'menu-act' && sender.frameId === 0) { inputQueue(() => rc?.tabId === sender.tab.id && guarded(() => menuAction(m.act), /tab$/.test(m.act) ? 25000 : 2500)); return; }
    if (m.op === 'blocked') { if (Object.hasOwn(BLOCKED, m.what)) tell(BLOCKED[m.what]); return; }
    if (m.op === 'copied') { shareClip().catch((e) => console.warn('[universal-mouse] clipboard', e)); return; }
    if (m.op === 'view') resizeView(num(m.w), num(m.h));
    reply({ x: rc.x, y: rc.y, look: rc.look });
    return;
  }
  if (m.op === 'remote') { onRemote(m.id, m.msg).catch((e) => console.warn('[universal-mouse]', e)); return; }
  if (m.op === 'status') {
    if (!m.open && rc?.peer === m.id) inputQueue(release);
    // Rớt mạng: tìm lại ngay, không đợi nhịp 5 phút.
    if (!m.open) setTimeout(() => announce().then(() => connectAll(false)).catch(() => {}), 2000);
    refreshEdges();
    return;
  }
  if (Object.hasOwn(uiOps, m.op)) {
    uiOps[m.op](m).then((result) => reply({ result }), (e) => reply({ error: e.message }));
    return true;
  }
});
