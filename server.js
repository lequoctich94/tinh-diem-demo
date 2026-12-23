// Bảng điểm đối kháng - không cần thư viện, lưu file JSON.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PIN = '1234'; // PIN admin cố định
const JUDGE_PIN = '8888'; // PIN giám khảo (chỉ được bấm điểm trong trận, không vào được admin)
const DATA = path.join(__dirname, 'data.json');
const PERF_HOLD = +process.env.PERF_HOLD || 8000; // ms: chấm xong 1 thí sinh thì giữ thẻ điểm rồi chuyển sang bảng xếp hạng
const PUB = path.join(__dirname, 'public');

let db = { history: [], matches: [], last: null };
try { db = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch {}
db.tournaments = db.tournaments || []; // mỗi phần tử = 1 "nội dung" của giải (đối kháng / quyền / võ nhạc)
db.giai = db.giai || [];
db.matches = db.matches || []; // các trận đang diễn ra (nhiều trận cùng lúc)
let lastId = 0;
const uid = () => { let n = Date.now(); if (n <= lastId) n = lastId + 1; return lastId = n; };
// Chuyển dữ liệu cũ: mỗi sơ đồ cũ -> 1 giải có 1 nội dung đối kháng
{
  const byName = {}; db.giai.forEach(g => byName[g.name] = g);
  db.tournaments.forEach(t => {
    if (t.giaiId) return;
    let g = byName[t.name];
    if (!g) { g = { id: uid(), name: t.name, created: t.created || new Date().toISOString() }; db.giai.push(g); byName[t.name] = g; }
    t.giaiId = g.id; t.type = t.type || 'doikhang'; t.name = t.weight || 'Đối kháng';
  });
  if (db.shared && !db.screen) db.screen = { kind: 'bracket', tid: db.shared };
  delete db.shared;
  if (db.current) { db.current.mid = db.current.mid || uid(); db.matches.push(db.current); }
  delete db.current;
  db.matches.forEach(m => { m.mid = m.mid || uid(); if (m.tid && !m.gid) { const t = db.tournaments.find(t => t.id === m.tid); if (t) m.gid = t.giaiId; } });
}
// Số thứ tự ngắn (no) cho giải / nội dung / trận, để làm link gọn: /bangdiem/3, /tran/12, /ketqua/1
function ensureNo() {
  for (const [arr, rev] of [[db.giai, true], [db.tournaments, false], [db.history, true]]) {
    let mx = arr.reduce((m, x) => Math.max(m, x.no || 0), 0);
    (rev ? [...arr].reverse() : arr).forEach(x => { if (!x.no) x.no = ++mx; });
  }
}
const save = () => { ensureNo(); fs.writeFileSync(DATA, JSON.stringify(db, null, 2)); };
ensureNo();

// mỗi phần tử db.matches: {mid, blue, red, sb, sr, round, rounds, roundSec, phase, running, endsAt, remainMs}
// phase: 'ready' (chưa đấu) | 'live' | 'locked' (đã chốt hiệp)
function remaining(c) { return c.running ? Math.max(0, c.endsAt - Date.now()) : c.remainMs; }
function settle(c) { if (c && c.running && Date.now() >= c.endsAt) { c.running = false; c.remainMs = 0; c.phase = 'locked'; } }

// Điểm từng giám khảo hiện ngay lên bảng điểm khi nộp (jscores: {ghế: điểm}); jseats = ghế đã nộp
const pubT = t => t.entries ? { ...t, entries: t.entries.map(e => e.jscores ? { ...e, jseats: Object.keys(e.jscores).map(Number) } : e) } : t;
// Phiên bản code: đổi khi sửa file -> các trang đang mở tự tải lại
let verCache = 0, verAt = 0;
function codeVer() {
  if (Date.now() - verAt < 2000) return verCache;
  verAt = Date.now();
  let m = 0;
  try { for (const f of ['server.js', ...fs.readdirSync(PUB).map(x => path.join('public', x))]) m = Math.max(m, fs.statSync(path.join(__dirname, f)).mtimeMs); } catch {}
  return verCache = m;
}
const clients = new Set();
function view() {
  db.matches.forEach(settle);
  return { ver: codeVer(), now: Date.now(), matches: db.matches.map(c => ({ ...c, press: undefined, remainMs: remaining(c) })), last: db.last || null, tournaments: db.tournaments.map(pubT), giai: db.giai, screen: db.screen || null,
    shared: db.screen && db.screen.kind === 'bracket' ? db.screen.tid : null };
}
function broadcast() {
  const s = `data: ${JSON.stringify(view())}\n\n`;
  for (const r of clients) r.write(s);
}
setInterval(broadcast, 10000); // nhịp giữ kết nối + đồng bộ lại
setInterval(() => { if (db.matches.some(c => c.running && Date.now() >= c.endsAt)) { db.matches.forEach(settle); save(); broadcast(); } }, 500);


// ---- Giải đấu loại trực tiếp ----
// Vòng loại: khi số người miễn đấu nhiều (một nửa số ô trở lên) thì vòng đầu chỉ là vòng loại, người miễn đấu vào thẳng vòng sau.
function isPrelim(t) { const l0 = t.levels[0], byes = l0.filter(m => m.bye).length; return byes > 0 && (l0.length - byes) * 2 <= l0.length; }
function stageName(lv, L, pre) { if (pre && lv === 0) return 'Vòng loại'; return lv === L - 1 ? 'Chung kết' : lv === L - 2 ? 'Bán kết' : lv === L - 3 ? 'Tứ kết' : 'Vòng ' + (lv + 1); }
function buildTournament(a) {
  let names = String(a.fighters || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (names.length < 2) return null;
  if (names.length > 64) names = names.slice(0, 64);
  if (a.shuffle) for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }
  let size = 2; while (size < names.length) size *= 2;
  const half = size / 2, byes = size - names.length, real = half - byes;
  const levels = [], L = Math.log2(size);
  for (let lv = 0; lv < L; lv++) { levels.push([]); for (let i = 0; i < size >> (lv + 1); i++) levels[lv].push({ lv, i, blue: null, red: null, winner: null, sb: 0, sr: 0, bye: false, n: null }); }
  let k = 0;
  levels[0].forEach((m, i) => {
    if (i < real) { m.blue = names[k++]; m.red = names[k++]; }
    else { m.blue = names[k++]; m.bye = true; }
  });
  const t = { id: uid(), type: 'doikhang', giaiId: a.gid, name: (a.name || 'Đối kháng').trim(), weight: (a.weight || '').trim(),
    rounds: Math.max(1, Math.min(9, +a.rounds || 3)), roundSec: Math.max(10, Math.min(3600, +a.roundSec || 90)),
    jn: +a.jn === 3 ? 3 : 5,
    jwin: Math.max(1, Math.min(60, Math.round(+a.jwin) || 3)), jrule: a.jrule === 'side' ? 'side' : 'same',
    L, levels, champion: null, created: new Date().toISOString() };
  levels.forEach(lv => lv.forEach(m => { if (m.bye) setWinner(t, m, 'blue'); }));
  let n = 1; levels.forEach(lv => lv.forEach(m => { if (!m.bye) m.n = n++; }));
  return t;
}
function setWinner(t, m, side) {
  m.winner = side; m.soon = false;
  const name = side === 'blue' ? m.blue : m.red;
  if (m.lv === t.L - 1) { t.champion = name; return; }
  const nx = t.levels[m.lv + 1][m.i >> 1];
  nx[m.i % 2 === 0 ? 'blue' : 'red'] = name;
}
// ---- Nội dung biểu diễn (quyền, võ nhạc): giám khảo chấm điểm, xếp hạng theo tổng ----
function buildPerf(a) {
  const entries = String(a.entries || '').split('\n').map(x => x.trim()).filter(Boolean).slice(0, 200).map(l => {
    // "Tên - Câu lạc bộ": tách ở dấu '-' đầu tiên (vẫn nhận kiểu cũ "Tên | CLB | Bài")
    let name, unit, piece, leader = '';
    if (a.ctype === 'vonhac') { // võ nhạc: "Tên đội - Câu lạc bộ - Đội trưởng" (1 CLB có thể có nhiều đội)
      const sep = l.includes(' - ') ? ' - ' : '-', p = l.split(sep).map(x => x.trim());
      name = p[0]; unit = p[1] || ''; leader = p.slice(2).join(sep).trim(); piece = '';
    } else if (l.includes('|')) [name, unit, piece] = l.split('|').map(x => (x || '').trim());
    else { const i = l.indexOf('-'); name = (i < 0 ? l : l.slice(0, i)).trim(); unit = i < 0 ? '' : l.slice(i + 1).trim(); }
    return { id: uid(), name, unit: unit || '', piece: piece || '', leader, scores: null, total: null };
  }).filter(e => e.name);
  if (!entries.length) return null;
  return { id: uid(), type: a.ctype, giaiId: a.gid, name: (a.name || '').trim() || (a.ctype === 'quyen' ? 'Quyền' : 'Võ nhạc'),
    judges: Math.max(1, Math.min(9, Math.round(+a.judges) || 5)), maxScore: Math.max(1, Math.min(1000, +a.maxScore || 10)),
    method: ['trim', 'sum', 'avg'].includes(a.method) ? a.method : 'trim', entries, created: new Date().toISOString() };
}
function calcTotal(method, scores) {
  const s = [...scores].sort((x, y) => x - y), sum = x => x.reduce((p, q) => p + q, 0);
  const v = method === 'sum' ? sum(s) : method === 'avg' ? sum(s) / s.length : sum(s.length >= 3 ? s.slice(1, -1) : s);
  return Math.round(v * 100) / 100;
}
const findMatch = (t, lv, i) => t && t.levels[lv] && t.levels[lv][i];

// ---- Giám khảo đối kháng: đủ `need` giám khảo bấm cùng góc (và cùng số điểm) trong khung `win` thì mới tính điểm ----
let lastMid = 0;
const getM = a => a.mid ? db.matches.find(m => m.mid === +a.mid) : (db.matches.length === 1 ? db.matches[0] : null);
function judgePress(a) {
  const c = getM(a);
  if (!c || !c.jcfg) return { err: 'Chưa có trận chấm bằng giám khảo' };
  if (!c.running && c.phase !== 'live') return { err: 'Trận chưa bắt đầu hoặc hiệp đã chốt' }; // đang tạm dừng (phase live) vẫn chấm được
  const cfg = c.jcfg, seat = Math.round(+a.seat), pts = Math.round(+a.pts), side = a.side;
  if (!(seat >= 1 && seat <= cfg.n)) return { err: 'Ghế giám khảo không đúng' };
  if (side !== 'blue' && side !== 'red') return { err: 'Góc không đúng' };
  if (![-2, -1, 1, 2, 3].includes(pts)) return { err: 'Số điểm không đúng' };
  const now = Date.now();
  c.votes = (c.votes || []).filter(v => now - v.t <= cfg.win && !(v.seat === seat && v.side === side)); // bấm lại cùng góc thì thay phiếu cũ
  c.votes.push({ seat, side, pts, t: now });
  (c.press = c.press || []).push({ t: now, round: c.round, seat, side, pts }); if (c.press.length > 1000) c.press.shift();
  const same = c.votes.filter(v => v.side === side);
  let credit = null;
  if (cfg.rule === 'same') { const g = same.filter(v => v.pts === pts); if (g.length >= cfg.need) credit = { pts, seats: g.map(v => v.seat) }; }
  else if (same.length >= cfg.need) { // cùng góc là đủ: lấy số điểm nhiều giám khảo chọn nhất (hoà thì lấy nhỏ hơn)
    const cnt = {}; same.forEach(v => cnt[v.pts] = (cnt[v.pts] || 0) + 1);
    const best = Object.keys(cnt).map(Number).sort((x, y) => cnt[y] - cnt[x] || x - y)[0];
    credit = { pts: best, seats: same.map(v => v.seat) };
  }
  if (credit) {
    { const k = side === 'blue' ? 'sb' : 'sr'; c[k] = c[k] + credit.pts; }
    c.log.push({ t: now, round: c.round, side, delta: credit.pts, by: 'judges', seats: credit.seats.sort((x, y) => x - y) });
    c.votes = c.votes.filter(v => !(v.side === side && credit.seats.includes(v.seat)));
  }
  return { credit: !!credit };
}

// Tạo trận đang diễn ra từ 1 cặp trong sơ đồ (admin bấm "Đấu" hoặc giám khảo bấm bắt đầu)
function playMatch(t, m) {
  if (!m || m.winner || !m.blue || !m.red) return { err: 'Trận chưa sẵn sàng' };
  if (db.matches.some(x => x.tid === t.id && x.lv === m.lv && x.mi === m.i)) return { err: 'Trận này đang diễn ra' };
  const g = db.giai.find(g => g.id === t.giaiId);
  const c = { mid: (lastMid = uid()), gid: t.giaiId, tid: t.id, lv: m.lv, mi: m.i, tournament: g ? g.name : t.name, content: t.name, stage: stageName(m.lv, t.L, isPrelim(t)), weight: t.weight, matchNo: m.n,
    blue: m.blue, red: m.red, sb: 0, sr: 0, round: 1, rounds: t.rounds, base: t.rounds, roundSec: t.roundSec,
    phase: 'ready', running: false, endsAt: 0, remainMs: t.roundSec * 1000, log: [], votes: [], press: [],
    jcfg: { n: t.jn || 5, need: Math.floor((t.jn || 5) / 2) + 1, win: (t.jwin || 3) * 1000, rule: t.jrule || 'same' } };
  m.soon = false; db.matches.push(c); return { c };
}
// Một giám khảo bấm "Bắt đầu": nếu trận chưa được mở thì tạo luôn, rồi chạy đồng hồ
function judgeStart(a) {
  if (db.screen && db.screen.force) db.screen = null;
  let c = a.mid ? db.matches.find(m => m.mid === +a.mid) : null;
  if (!c) {
    const t = db.tournaments.find(t => t.id === +a.tid), m = findMatch(t, +a.lv, +a.i);
    if (!t || !m) return { err: 'Không có trận' };
    c = db.matches.find(x => x.tid === t.id && x.lv === m.lv && x.mi === m.i);
    if (!c) { if (!m.soon) return { err: 'Admin chưa mở trận này' }; const r = playMatch(t, m); if (r.err) return r; c = r.c; }
  }
  if (!c.jcfg) return { err: 'Trận này không chấm bằng giám khảo' };
  const seat = Math.round(+a.seat); if (!(seat >= 1 && seat <= c.jcfg.n)) return { err: 'Ghế giám khảo không đúng' };
  if (!c.running) {
    if (c.phase === 'locked' || c.remainMs <= 0) { // hết hiệp: giám khảo cho sang hiệp kế (như nút "Hiệp kế" của admin)
      if (c.round >= c.rounds) return { err: 'Đã hết hiệp cuối, chờ admin kết thúc hoặc cho hiệp phụ' };
      c.round++; c.phase = 'ready'; c.remainMs = c.roundSec * 1000; c.votes = [];
    }
    c.running = true; c.phase = 'live'; c.endsAt = Date.now() + c.remainMs;
  }
  return { mid: c.mid };
}

// Giám khảo chấm quyền / võ nhạc trên điện thoại: mỗi ghế nộp 1 điểm, đủ số giám khảo thì tự tính tổng
function judgePerf(a) {
  const t = db.tournaments.find(t => t.id === +a.tid), e = t && t.entries && t.entries.find(e => e.id === +a.eid);
  if (!e) return { err: 'Không có thí sinh' };
  if (!e.soon) return { err: 'Admin chưa mở mục này để chấm' };
  const seat = Math.round(+a.seat), sc = +a.score;
  if (!(seat >= 1 && seat <= t.judges)) return { err: 'Ghế giám khảo không đúng' };
  if (a.score === '' || a.score == null || !isFinite(sc) || sc < 0 || sc > t.maxScore) return { err: `Điểm phải từ 0 đến ${t.maxScore}` };
  e.jscores = e.jscores || {}; e.jscores[seat] = Math.round(sc * 100) / 100;
  const got = Object.keys(e.jscores).length;
  db.screen = { kind: 'entry', tid: t.id, eid: e.id, force: true }; db.last = null; // tự chiếu thí sinh đang được chấm lên bảng điểm
  if (got >= t.judges) {
    e.scores = Array.from({ length: t.judges }, (_, i) => e.jscores[i + 1]);
    e.total = calcTotal(t.method, e.scores); e.soon = false;
    setTimeout(() => { if (db.screen && db.screen.kind === 'entry' && db.screen.eid === e.id) { db.screen = { kind: 'ranking', tid: t.id, eid: null, force: true }; save(); broadcast(); } }, PERF_HOLD);
    return { done: true, total: e.total };
  }
  return { got, need: t.judges };
}
function act(a) {
  if (['new', 'play', 'start'].includes(a.type) && db.screen && db.screen.force) db.screen = null; // bắt đầu trận mới thì màn hình quay về bảng điểm trận
  const c = getM(a);
  switch (a.type) {
    case 'new': {
      const rounds = Math.max(1, Math.min(9, +a.rounds || 3));
      const roundSec = Math.max(10, Math.min(3600, +a.roundSec || 90));
      const tournament = (a.tournament || 'Giải giao hữu').trim();
      const stage = a.stage || 'Vòng loại';
      const matchNo = db.history.filter(h => h.tournament === tournament).length + 1;
      db.matches.push({ mid: (lastMid = uid()), tournament, stage, weight: (a.weight || '').trim(), matchNo, blue: (a.blue || 'Góc xanh').trim(), red: (a.red || 'Góc đỏ').trim(), sb: 0, sr: 0,
        round: 1, rounds, base: rounds, roundSec, phase: 'ready', running: false, endsAt: 0, remainMs: roundSec * 1000, log: [] });
      break;
    }
    case 'newGiai': {
      const name = String(a.name || '').trim(); if (!name) return 'Nhập tên giải';
      db.giai.unshift({ id: uid(), name, created: new Date().toISOString() }); break;
    }
    case 'delGiai': {
      const ids = db.tournaments.filter(t => t.giaiId === a.gid).map(t => t.id);
      if (db.matches.some(m => ids.includes(m.tid))) return 'Đang có trận của giải này';
      db.tournaments = db.tournaments.filter(t => t.giaiId !== a.gid);
      db.history = db.history.filter(h => !ids.includes(h.tid));
      db.giai = db.giai.filter(g => g.id !== a.gid);
      if (db.screen && (ids.includes(db.screen.tid) || db.screen.gid === a.gid)) db.screen = null;
      if (db.last && ids.includes(db.last.tid)) db.last = null;
      break;
    }
    // Thêm nội dung vào giải: ctype = doikhang | quyen | vonhac
    case 'newContent': {
      if (!db.giai.find(g => g.id === a.gid)) return 'Không có giải';
      let t;
      if (a.ctype === 'doikhang') { t = buildTournament(a); if (!t) return 'Cần ít nhất 2 võ sinh'; }
      else if (a.ctype === 'quyen' || a.ctype === 'vonhac') { t = buildPerf(a); if (!t) return 'Nhập ít nhất 1 thí sinh'; }
      else return 'Loại nội dung không đúng';
      db.tournaments.push(t); break;
    }
    case 'setScoring': { // đổi cách chấm điểm của nội dung đối kháng (trận đang chạy giữ cấu hình cũ)
      const t = db.tournaments.find(t => t.id === a.tid); if (!t || t.type !== 'doikhang') return 'Không có nội dung';
      t.jn = +a.jn === 3 ? 3 : 5;
      t.jwin = Math.max(1, Math.min(60, Math.round(+a.jwin) || 3)); t.jrule = a.jrule === 'side' ? 'side' : 'same';
      db.matches.filter(m => m.tid === t.id && m.jcfg).forEach(m => { m.jcfg = { n: t.jn, need: Math.floor(t.jn / 2) + 1, win: t.jwin * 1000, rule: t.jrule }; m.votes = []; }); // áp dụng luôn cho trận đang chạy (để test)
      break;
    }
    // Đánh dấu "sắp diễn ra": giám khảo mới thấy và chọn được trận / thí sinh này
    case 'soon': {
      const t = db.tournaments.find(t => t.id === a.tid); if (!t) return 'Không có nội dung';
      const x = t.entries ? t.entries.find(e => e.id === a.eid) : findMatch(t, a.lv, a.i);
      if (!x) return 'Không có mục này';
      if (t.levels && (x.winner || x.bye || !x.blue || !x.red)) return 'Trận chưa sẵn sàng';
      x.soon = a.on === undefined ? !x.soon : !!a.on; break;
    }
    case 'scoreEntry': {
      const t = db.tournaments.find(t => t.id === a.tid), e = t && t.entries && t.entries.find(e => e.id === a.eid);
      if (!e) return 'Không có thí sinh';
      const sc = Array.isArray(a.scores) ? a.scores.map(Number) : [];
      if (sc.length !== t.judges || sc.some(x => !isFinite(x) || x < 0 || x > t.maxScore)) return `Cần ${t.judges} điểm, mỗi điểm từ 0 đến ${t.maxScore}`;
      e.scores = sc; e.total = calcTotal(t.method, sc); e.jscores = null; e.soon = false; break;
    }
    case 'resetEntry': {
      const t = db.tournaments.find(t => t.id === a.tid), e = t && t.entries && t.entries.find(e => e.id === a.eid);
      if (e) { e.scores = null; e.total = null; e.jscores = null; } break;
    }
    // Chiếu lên màn hình khán giả theo id: bracket | entry | ranking
    case 'show': {
      const t = db.tournaments.find(t => t.id === a.tid); if (!t) return 'Không có nội dung';
      if (a.kind === 'entry' && !(t.entries && t.entries.find(e => e.id === a.eid))) return 'Không có thí sinh';
      if (!['bracket', 'entry', 'ranking'].includes(a.kind)) return 'Loại không đúng';
      db.screen = { kind: a.kind, tid: t.id, eid: a.eid || null, force: true }; db.last = null; break;
    }
    case 'showSummary': if (!db.giai.find(g => g.id === a.gid)) return 'Không có giải'; db.screen = { kind: 'summary', gid: a.gid, at: Date.now(), force: true }; db.last = null; break;
    case 'hide': db.screen = null; break;
    case 'shareBracket': if (!db.tournaments.find(t => t.id === a.tid)) return 'Không có giải'; db.screen = { kind: 'bracket', tid: a.tid, eid: null, force: true }; db.last = null; break;
    case 'unshareBracket': db.screen = null; break;
    case 'newTournament': { // (cũ) tạo sơ đồ đối kháng, giữ để tương thích
      const t = buildTournament(a); if (!t) return 'Cần ít nhất 2 võ sinh';
      db.tournaments.unshift(t); break;
    }
    case 'delTournament': {
      // xoá giải (theo id) hoặc nhóm trận cũ không có sơ đồ (theo tên) cùng toàn bộ kết quả đã lưu
      if (db.matches.some(c => a.tid ? c.tid === a.tid : (!c.tid && c.tournament === a.name))) return 'Đang có trận của giải này';
      const same = h => a.tid ? h.tid === a.tid : (!h.tid && (h.tournament || 'Giải giao hữu') === a.name); // trận cũ chưa có tên giải = 'Giải giao hữu'
      db.tournaments = db.tournaments.filter(t => t.id !== a.tid);
      db.history = db.history.filter(h => !same(h));
      if (db.screen && db.screen.tid === a.tid) db.screen = null;
      if (db.last && same(db.last)) db.last = null;
      break;
    }
    case 'play': {
      const t = db.tournaments.find(t => t.id === a.tid), m = findMatch(t, a.lv, a.i);
      const r = playMatch(t, m); if (r.err) return r.err;
      break;
    }
    case 'score': {
      if (!c) return;
      const d = +a.delta; if (!d) return;
      const k = a.side === 'blue' ? 'sb' : 'sr';
      c[k] = c[k] + d;
      c.log.push({ t: Date.now(), round: c.round, side: a.side, delta: d, by: a.by || 'admin' });
      break;
    }
    case 'start': if (c && c.phase !== 'locked' && !c.running && c.remainMs > 0) { c.running = true; c.phase = 'live'; c.endsAt = Date.now() + c.remainMs; } break;
    case 'pause': if (c && c.running) { c.remainMs = remaining(c); c.running = false; c.votes = []; } break;
    case 'lock': if (c) { c.remainMs = remaining(c); c.running = false; c.phase = 'locked'; c.votes = []; } break;
    case 'extra': if (c && c.sb === c.sr && !c.running) { c.base = c.base || c.rounds; c.rounds++; c.round = c.rounds; c.phase = 'ready'; c.remainMs = c.roundSec * 1000; } else return 'Chỉ cho hiệp phụ khi đang hoà'; break;
    case 'next': if (c && c.round < c.rounds) { c.round++; c.phase = 'ready'; c.running = false; c.remainMs = c.roundSec * 1000; } break;
    case 'reset': if (c && !c.running) { c.remainMs = c.roundSec * 1000; c.phase = 'ready'; } break;
    case 'finish': {
      if (!c) return;
      let winner = c.sb === c.sr ? 'hoa' : c.sb > c.sr ? 'blue' : 'red', tiebreak = false;
      if (winner === 'hoa') {
        if (a.winner === 'blue' || a.winner === 'red') { winner = a.winner; tiebreak = true; }
        else if (!(a.draw && !c.tid)) return 'HOA'; // hoà: phải đấu hiệp phụ / xử thắng (trận giao hữu được ghi nhận hoà)
      }
      const rec = { id: uid(), mid: c.mid, at: new Date().toISOString(), blue: c.blue, red: c.red, sb: c.sb, sr: c.sr,
        rounds: c.round, extra: c.round > (c.base || c.rounds), winner, tiebreak, log: c.log, press: c.press || undefined, jcfg: c.jcfg || undefined, tid: c.tid,
        tournament: c.tournament, content: c.content, stage: c.stage, weight: c.weight, matchNo: c.matchNo };
      if (c.tid) {
        const t = db.tournaments.find(t => t.id === c.tid), m = findMatch(t, c.lv, c.mi);
        if (m && !m.winner) { m.sb = c.sb; m.sr = c.sr; m.histId = rec.id; setWinner(t, m, winner); }
      }
      db.history.unshift(rec); db.last = rec;
      db.matches = db.matches.filter(x => x !== c);
      break;
    }
    case 'cancel': if (c) db.matches = db.matches.filter(x => x !== c); break;
    case 'clearLast': db.last = null; break;
    case 'delHistory': db.history = db.history.filter(h => h.id !== a.id); break;
  }
  save(); broadcast();
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`data: ${JSON.stringify(view())}\n\n`);
    clients.add(res); req.on('close', () => clients.delete(res));
    return;
  }
  if (url === '/api/history') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(db.history)); }
  if (url === '/api/data') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ giai: db.giai, contents: db.tournaments.map(pubT) })); }
  if (url === '/api/tournament') {
    const id = +new URL(req.url, 'http://x').searchParams.get('id');
    const t = db.tournaments.find(t => t.id === id);
    res.writeHead(t ? 200 : 404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(t ? pubT(t) : {}));
  }
  if (url === '/api/match') {
    const q = new URL(req.url, 'http://x').searchParams, id = +q.get('id'), no = +q.get('no');
    const m = db.history.find(h => id ? h.id === id : no && h.no === no);
    res.writeHead(m ? 200 : 404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(m || {}));
  }
  if (url === '/api/judge' && req.method === 'POST') {
    if (req.headers['x-jpin'] !== JUDGE_PIN) { res.writeHead(401); return res.end('PIN giám khảo sai'); }
    let b = ''; req.on('data', d => { b += d; if (b.length > 1e4) req.destroy(); });
    req.on('end', () => { try { const j = JSON.parse(b); if (j.action === 'ctl') { // giám khảo ghế 1 hoặc 2 điều khiển trận: tạm dừng / chốt hiệp / hiệp phụ / kết thúc
      if (![1, 2].includes(Math.round(+j.seat))) { res.writeHead(409); return res.end('Chỉ giám khảo ghế 1 hoặc 2 được điều khiển trận'); }
      const c = db.matches.find(m => m.mid === +j.mid);
      if (!c || !c.jcfg) { res.writeHead(409); return res.end('Không có trận'); }
      if (!['pause', 'lock', 'extra', 'finish', 'score', 'reset', 'next', 'cancel'].includes(j.cmd)) { res.writeHead(400); return res.end('bad'); }
      if (j.cmd === 'score' && !([-3, -2, -1, 1, 2, 3].includes(+j.delta) && (j.side === 'blue' || j.side === 'red'))) { res.writeHead(400); return res.end('bad'); }
      const e = act({ type: j.cmd, mid: c.mid, winner: j.winner, side: j.side, delta: j.delta, by: 'seat' + Math.round(+j.seat) }); res.writeHead(e ? 409 : 200); return res.end(e || 'ok');
    }
    if (j.action === 'perf') { const r = judgePerf(j); if (r.err) { res.writeHead(409); return res.end(r.err); } save(); broadcast(); res.writeHead(200); return res.end(JSON.stringify(r)); } if (j.action === 'start') { const r = judgeStart(j); if (r.err) { res.writeHead(409); return res.end(r.err); } save(); broadcast(); res.setHeader('x-mid', r.mid); res.writeHead(200); return res.end('ok'); } const r = judgePress(j); if (r.err) { res.writeHead(409); return res.end(r.err); } save(); broadcast(); res.writeHead(200); res.end(r.credit ? 'credit' : 'ok'); } catch { res.writeHead(400); res.end('bad'); } });
    return;
  }
  if (url === '/api/jcheck' && req.method === 'POST') { res.writeHead(req.headers['x-jpin'] === JUDGE_PIN ? 200 : 401); return res.end(); }
  if (url === '/api/check' && req.method === 'POST') {
    res.writeHead(req.headers['x-pin'] === PIN ? 200 : 401); return res.end();
  }
  if (url === '/api/action' && req.method === 'POST') {
    if (req.headers['x-pin'] !== PIN) { res.writeHead(401); return res.end('PIN sai'); }
    let b = ''; req.on('data', d => { b += d; if (b.length > 1e5) req.destroy(); });
    req.on('end', () => { try { lastMid = 0; const e = act(JSON.parse(b)); if (!e && lastMid) res.setHeader('x-mid', lastMid); res.writeHead(e ? 409 : 200); res.end(e || 'ok'); } catch { res.writeHead(400); res.end('bad'); } });
    return;
  }
  if (url === '/referee') { res.writeHead(301, { Location: '/admin' }); return res.end(); } // link cũ
  // Link gọn: /bangdiem (màn chiếu) · /bangdiem/3 (nội dung số 3) · /bangdiem/3/2 (thí sinh thứ 2) · /tran/12 · /ketqua · /ketqua/1 (giải số 1)
  const sm = url.replace(/\/+$/, '').match(/^\/(bangdiem|tran|ketqua)(?:\/(\d+))?(?:\/(\d+))?$/);
  if (sm) { const f = { bangdiem: sm[2] ? 'bracket.html' : 'display.html', tran: 'match.html', ketqua: 'history.html' }[sm[1]];
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' }); return fs.createReadStream(path.join(PUB, f)).pipe(res); }
  const map = { '/': 'display.html', '/display': 'display.html', '/admin': 'admin.html', '/history': 'history.html', '/match': 'match.html', '/bracket': 'bracket.html', '/gk': 'gk.html' };
  const f = path.join(PUB, map[url] || url);
  if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('404'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`Bảng điểm: http://localhost:${PORT}/  |  Admin: /admin (PIN ${PIN})  |  Giám khảo: /gk (PIN ${JUDGE_PIN})`));
