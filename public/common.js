const Q = new URLSearchParams(location.search);
let matches = [], selMid = +Q.get('m') || null; // selMid: trận đang xem/điều khiển trên trang này
const qG = +Q.get('g') || null;
const visMatches = () => matches.filter(m => (!qG || m.gid === qG) && (!+Q.get('m') || m.mid === +Q.get('m')));
function setMid(id) { selMid = id; state = pick(); }
let loaded = false, autoOne = true; // chỉ có 1 trận thì tự chọn (admin tắt)
function pick() { const v = visMatches(); return (selMid && v.find(m => m.mid === selMid)) || (!selMid && autoOne && v.length === 1 ? v[0] : null); }
let offset = 0, state = null, last = null, tournaments = [], shared = null, giai = [], screen = null;
let ver0 = null, lastMsg = 0, es = null, onS = null;
function open_() {
  if (es) es.close();
  es = new EventSource('/api/stream');
  es.onmessage = e => {
    lastMsg = Date.now();
    const v = JSON.parse(e.data);
    if (v.ver) { if (ver0 === null) ver0 = v.ver; else if (v.ver !== ver0) return location.reload(); }
    offset = v.now - Date.now(); matches = v.matches || []; last = v.last; tournaments = v.tournaments || []; shared = v.shared; giai = v.giai || []; screen = v.screen || null;
    loaded = true; matches.forEach(m => m._at = v.now); state = pick(); onS(state);
  };
}
function connect(onState) {
  onS = onState; lastMsg = Date.now(); open_();
  setInterval(() => { if (Date.now() - lastMsg > 25000) { lastMsg = Date.now(); open_(); } }, 5000); // mất kết nối > 25s thì nối lại
  document.addEventListener('visibilitychange', () => { if (!document.hidden) open_(); });
}
function leftMs(c) { return c.running ? Math.max(0, c.remainMs - (Date.now() + offset - c._at)) : c.remainMs; }
const fmt = ms => { const s = Math.ceil(ms / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const PHASE = { ready: 'CHUẨN BỊ', live: 'ĐANG ĐẤU', locked: 'ĐÃ CHỐT' };

// ---- Sơ đồ nhánh đấu (dùng chung cho trang khán giả và /bracket) ----
const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isPrelim = t => { const l = t.levels[0], b = l.filter(m => m.bye).length; return b > 0 && (l.length - b) * 2 <= l.length; };
const stageName = (lv, L, pre) => pre && lv === 0 ? 'Vòng loại' : lv === L - 1 ? 'Chung kết' : lv === L - 2 ? 'Bán kết' : lv === L - 3 ? 'Tứ kết' : 'Vòng ' + (lv + 1);
function bracketHTML(t) {
  const pre = isPrelim(t);
  return `<div class="cols">` + t.levels.map((lv, li) => `<div class="col"><h3>${stageName(li, t.L, pre)}</h3><div class="cm">` + lv.filter(m => !(pre && m.bye)).map(m => {
    const lm = matches.find(x => x.tid === t.id && x.lv === m.lv && x.mi === m.i), live = !!lm;
    const row = (side, name, sc) => `<div class="r ${side === 'blue' ? 'b' : 'rd'} ${m.winner === side ? 'w' : m.winner ? 'l' : ''}"><span>${name ? escH(name) : '<span class="dim">chờ…</span>'}</span><span>${m.winner && !m.bye ? sc : live ? (side === 'blue' ? lm.sb : lm.sr) : ''}</span></div>`;
    const head = `<div class="h"><span>${m.n ? 'Trận ' + m.n : 'Miễn đấu'}</span><span>${live ? '🔴 ĐANG ĐẤU' : m.histId ? `<a href="/match?id=${m.histId}">Chi tiết</a>` : ''}</span></div>`;
    return `<div class="mt ${live ? 'live' : ''} ${li === t.L - 1 ? 'fin' : ''}">${head}${row('blue', m.blue, m.sb)}${m.bye ? '<div class="r rd dim">—</div>' : row('red', m.red, m.sr)}</div>`;
  }).join('') + `</div></div>`).join('') + `</div>`;
}

const roundLabel = c => { const b = c.base || c.rounds; return c.round > b ? (c.round - b > 1 ? 'HIỆP PHỤ ' + (c.round - b) : 'HIỆP PHỤ') : `HIỆP ${c.round}/${b}`; };
const resultText = m => m.winner === 'hoa' ? 'Hòa' : 'Thắng: ' + (m.winner === 'blue' ? m.blue : m.red) + ' · Thua: ' + (m.winner === 'blue' ? m.red : m.blue);

// ---- Nội dung biểu diễn (quyền / võ nhạc) ----
const TYPE_TXT = { doikhang: 'Đối kháng', quyen: 'Quyền', vonhac: 'Võ nhạc' };
const METHOD_TXT = { trim: 'Bỏ điểm cao nhất và thấp nhất, cộng các điểm còn lại', sum: 'Cộng tổng điểm các giám khảo', avg: 'Trung bình điểm các giám khảo' };
const giaiName = t => ((giai.find(g => g.id === t.giaiId) || {}).name) || '';
const titleOf = t => [giaiName(t), t.name].filter(Boolean).join(' · ');
// Dòng phụ của 1 thí sinh/đội: câu lạc bộ · (bài) · đội trưởng
const subOf = e => [e.unit, e.piece, e.leader ? 'Đội trưởng: ' + e.leader : ''].filter(Boolean).join(' · ');
const medal = r => r === 1 ? '🥇' : r === 2 ? '🥈' : r === 3 ? '🥉' : '';
// Danh sách đã chấm, xếp hạng giảm dần theo tổng điểm (bằng điểm thì cùng hạng)
function rankEntries(t) {
  const done = (t.entries || []).filter(e => e.total != null).sort((a, b) => b.total - a.total);
  let rank = 0, prev = null; done.forEach((e, i) => { if (e.total !== prev) { rank = i + 1; prev = e.total; } e.rank = rank; });
  return done;
}
function rankingHTML(t) {
  const rows = rankEntries(t), left = (t.entries || []).length - rows.length;
  return `<table class="rk"><tr><th>Hạng</th><th class="l">${t.type === 'vonhac' ? 'Đội' : 'Thí sinh'}</th><th class="l">Câu lạc bộ</th><th>Điểm</th></tr>` +
    (rows.length ? rows.map(e => `<tr class="r${Math.min(e.rank, 4)}"><td>${medal(e.rank) || e.rank}</td><td class="l">${escH(e.name)}${e.piece || e.leader ? `<small> · ${escH([e.piece, e.leader ? 'ĐT: ' + e.leader : ''].filter(Boolean).join(' · '))}</small>` : ''}</td><td class="l">${escH(e.unit)}</td><td><b>${e.total}</b></td></tr>`).join('') : `<tr><td colspan="4" class="dim">Chưa có điểm</td></tr>`) +
    `</table>` + (left > 0 && rows.length ? `<div class="rkn">Còn ${left} ${t.type === 'vonhac' ? 'đội' : 'thí sinh'} chưa thi</div>` : '');
}
// Thẻ điểm 1 thí sinh: điểm từng giám khảo (gạch mờ điểm bị bỏ nếu tính "bỏ cao nhất/thấp nhất") + tổng
function entryHTML(t, e) {
  const sc = e.scores, js = e.jscores || {}; let lo = -1, hi = -1; // chưa đủ giám khảo: hiện dần điểm từng GK đã nộp
  if (sc && t.method === 'trim' && sc.length >= 3) { lo = sc.indexOf(Math.min(...sc)); hi = sc.lastIndexOf(Math.max(...sc)); if (hi === lo) hi = sc.length - 1; }
  const chips = Array.from({ length: t.judges }, (_, i) => { const v = sc ? sc[i] : js[i + 1]; return `<span class="jc ${i === lo || i === hi ? 'drop' : ''}"><i>GK${i + 1}</i>${v != null ? v : '–'}</span>`; }).join('');
  return `<div class="ec"><div class="ek">${escH(t.name)}</div><div class="en">${escH(e.name)}</div>
    <div class="eu">${escH(subOf(e))}</div>
    <div class="ej">${chips}</div><div class="et">${e.total != null ? e.total : '…'}</div><div class="em">${escH(METHOD_TXT[t.method] || '')}</div></div>`;
}
// Tính tổng điểm (giống server): trim = bỏ cao nhất & thấp nhất rồi cộng, sum = cộng, avg = trung bình
function calcTotal(method, scores) {
  const s = [...scores].sort((x, y) => x - y), sum = x => x.reduce((p, q) => p + q, 0);
  const v = method === 'sum' ? sum(s) : method === 'avg' ? sum(s) / s.length : sum(s.length >= 3 ? s.slice(1, -1) : s);
  return Math.round(v * 100) / 100;
}
