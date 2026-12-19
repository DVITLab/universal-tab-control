// Giữ các kết nối WebRTC. Tài liệu này sống lâu hơn service worker.
// Không dùng STUN/TURN: chỉ nối được khi 2 máy thấy nhau trực tiếp trong mạng nội bộ.
const peers = new Map(); // id -> {id, pc, dc, open, nonce, startedAt}
let me = null;
let capture = null; // {port, peer}: tab ở máy này đang điều khiển máy `peer`

const bg = (m) => chrome.runtime.sendMessage({ to: 'bg', ...m }).catch(() => {});

function closePeer(id) {
  const p = peers.get(id);
  if (!p) return;
  peers.delete(id);
  p.pc.close();
  if (p.open) down(p);
}

function down(p) {
  p.open = false;
  if (capture?.peer === p.id) capture.port.postMessage({ t: 'leave', reason: 'Connection lost' });
  bg({ op: 'status', id: p.id, open: false });
}

function newPeer(id, nonce) {
  closePeer(id);
  const pc = new RTCPeerConnection({ iceServers: [] });
  const p = { id, pc, dc: null, fast: null, open: false, nonce, startedAt: Date.now() };
  peers.set(id, p);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' && p.open && peers.get(id) === p) closePeer(id);
  };
  return p;
}

// ---------- Clipboard ----------
const PART = 30000; // WebRTC không nhận tin quá lớn
const MAX_CLIP = 1e6;
let lastCapture = { peer: null, at: 0 };
const mayShare = (id) => capture?.peer === id || (lastCapture.peer === id && Date.now() - lastCapture.at < 3000);

// navigator.clipboard đòi trang phải có tiêu điểm, offscreen thì không bao giờ có. execCommand thì không cần.
function readClip() {
  const out = { text: '', html: '' };
  const box = document.body.appendChild(document.createElement('textarea'));
  box.onpaste = (e) => {
    e.preventDefault();
    out.text = e.clipboardData.getData('text/plain');
    out.html = e.clipboardData.getData('text/html');
  };
  box.focus();
  document.execCommand('paste');
  box.remove();
  if (out.text.length > MAX_CLIP) return { text: '', html: '' };
  if (out.html.length > MAX_CLIP) out.html = '';
  return out;
}
function writeClip({ text, html }) {
  if (typeof text !== 'string' || !text) return false;
  const box = document.body.appendChild(document.createElement('textarea'));
  box.value = ' ';
  box.select();
  box.oncopy = (e) => {
    e.preventDefault();
    e.clipboardData.setData('text/plain', text);
    if (typeof html === 'string' && html) e.clipboardData.setData('text/html', html);
  };
  const ok = document.execCommand('copy');
  box.remove();
  return ok;
}

const hello = () => ({ t: 'hello', name: me.name, os: me.os, v: me.v, allow: me.allow });

function useChannel(p, dc) {
  p.dc = dc;
  dc.onopen = () => {
    if (peers.get(p.id) !== p) return;
    p.open = true;
    dc.send(JSON.stringify(hello()));
    bg({ op: 'status', id: p.id, open: true });
  };
  dc.onclose = () => { if (peers.get(p.id) === p) closePeer(p.id); };
  dc.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    p.heard = Date.now();
    if (msg.t === 'part') { // tin dài được cắt khúc, ghép lại theo thứ tự
      p.parts = (p.parts || '') + String(msg.s);
      if (p.parts.length > MAX_CLIP * 4) p.parts = '';
      if (!msg.end) return;
      try { msg = JSON.parse(p.parts); } catch { return; } finally { p.parts = ''; }
    }
    // Clipboard chỉ mở cho máy mà máy này đang điều khiển (hoặc vừa điều khiển xong).
    if (msg.t === 'clip') { if (mayShare(p.id)) writeClip(msg); return; }
    if (msg.t === 'want-clip') { if (capture?.peer === p.id) send(p.id, { t: 'clip-is', ...readClip() }); return; }
    if (msg.t === 'ping') { p.pings = true; return; }
    if (['entered', 'refused', 'leave'].includes(msg.t)) {
      if (capture?.peer === p.id) capture.port.postMessage(msg);
    } else {
      bg({ op: 'remote', id: p.id, msg });
    }
  };
}

// Kênh chuột: không chờ gói bị rớt, vì gói sau đã chứa vị trí mới hơn.
function useFast(p, dc) {
  p.fast = dc;
  dc.onmessage = (e) => p.dc?.onmessage?.(e);
}

function send(id, msg) {
  const p = peers.get(id);
  if (!p?.open || p.dc.readyState !== 'open') return false;
  const fast = msg.t === 'm' && !msg.sure && p.fast?.readyState === 'open';
  // Mạng đang nghẽn thì bỏ bớt vị trí cũ thay vì xếp hàng.
  if (fast && p.fast.bufferedAmount > 2000) return true;
  const data = JSON.stringify(msg);
  if (data.length <= PART) (fast ? p.fast : p.dc).send(data);
  else for (let i = 0; i < data.length; i += PART) p.dc.send(JSON.stringify({ t: 'part', s: data.slice(i, i + PART), end: i + PART >= data.length }));
  return true;
}

function gathered(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(done, 3000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(timer); done(); }
    });
  });
}

// Phát hiện sớm máy kia tắt hoặc ngủ, thay vì chờ WebRTC tự báo (khoảng 15 giây).
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const slept = now - lastTick > 5000; // chính máy này vừa ngủ dậy: cho máy kia thêm thời gian
  lastTick = now;
  for (const p of [...peers.values()]) {
    if (!p.open) continue;
    if (slept) p.heard = now;
    send(p.id, { t: 'ping' });
    if (p.pings && now - p.heard > 6000) closePeer(p.id);
  }
}, 1500);

const ops = {
  init(m) {
    const changed = me && (me.name !== m.me.name || me.allow !== m.me.allow);
    me = m.me;
    if (changed) for (const p of peers.values()) send(p.id, hello());
    return true;
  },
  async rtt() {
    const out = {};
    for (const p of peers.values()) {
      if (!p.open) continue;
      for (const s of (await p.pc.getStats()).values()) {
        if (s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null) out[p.id] = Math.round(s.currentRoundTripTime * 1000);
      }
    }
    return out;
  },
  readClip,
  writeClip,
  status() { return [...peers.values()].filter((p) => p.open).map((p) => p.id); },
  send(m) { return send(m.id, m.msg); },
  // Trả về null nếu đã nối hoặc vừa mới thử, trừ khi force.
  async offer(m) {
    const old = peers.get(m.id);
    if (old && !m.force && (old.open || Date.now() - old.startedAt < 45000)) return null;
    const p = newPeer(m.id, crypto.randomUUID());
    useChannel(p, p.pc.createDataChannel('input'));
    useFast(p, p.pc.createDataChannel('move', { ordered: false, maxRetransmits: 0 }));
    await p.pc.setLocalDescription(await p.pc.createOffer());
    await gathered(p.pc);
    return { nonce: p.nonce, sdp: p.pc.localDescription.sdp };
  },
  async accept(m) {
    const p = newPeer(m.id, m.nonce);
    p.pc.ondatachannel = (e) => (e.channel.label === 'move' ? useFast : useChannel)(p, e.channel);
    await p.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    await p.pc.setLocalDescription(await p.pc.createAnswer());
    await gathered(p.pc);
    return { nonce: m.nonce, sdp: p.pc.localDescription.sdp };
  },
  async answer(m) {
    const p = peers.get(m.id);
    if (!p || p.nonce !== m.nonce || p.pc.signalingState !== 'have-local-offer') return false;
    await p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
    return true;
  },
  // Ghép bằng mã: chưa biết id máy kia khi tạo offer, nên đổi tên khóa khi nhận answer.
  rename(m) {
    const p = peers.get(m.from);
    if (!p) return false;
    closePeer(m.id);
    peers.delete(m.from);
    p.id = m.id;
    peers.set(m.id, p);
    p.pc.onconnectionstatechange = () => {
      if (p.pc.connectionState === 'failed' && peers.get(p.id) === p) closePeer(p.id);
    };
    return true;
  },
};

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.to !== 'off' || sender.tab || !ops[m.op]) return;
  Promise.resolve(ops[m.op](m)).then(
    (result) => reply({ result }),
    (e) => reply({ error: String(e?.message || e) }),
  );
  return true;
});

// Trang web đang giữ chuột gửi sự kiện thẳng tới đây, không qua service worker.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'capture') return;
  port.onMessage.addListener((msg) => {
    if (msg.t === 'enter') {
      if (capture && capture.port !== port) {
        capture.port.postMessage({ t: 'leave' });
        send(capture.peer, { t: 'exit' });
      }
      capture = { port, peer: msg.peer };
      if (!send(msg.peer, { t: 'enter', sid: msg.sid, side: msg.side, ratio: msg.ratio, os: me.os, name: me.name, cursor: msg.cursor })) {
        capture = null;
        port.postMessage({ t: 'refused', reason: 'Other device not connected' });
      }
    } else if (capture?.port === port) {
      send(capture.peer, msg);
    }
  });
  port.onDisconnect.addListener(() => {
    if (capture?.port !== port) return;
    send(capture.peer, { t: 'exit' });
    lastCapture = { peer: capture.peer, at: Date.now() };
    capture = null;
  });
});
