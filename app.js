/* =========================================================
   app.js — logika "Siapa Bayar Billiard?"
   Penyimpanan lewat Store (storage.js), jadi file ini tidak
   peduli data disimpan di localStorage atau server.
   ========================================================= */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rp = n => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Math.round(n));
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const fmtDate = d => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }); };

/* ---------- 1. State ---------- */
// players: {id,name,active}  (active=false = disembunyikan, riwayat tetap utuh)
// sessions: {id,ts,date,place,amount,payerId,participants:[id],note}
// settings: {mode:'rotasi'|'saldo', criterion:'lama'|'total', present:[id]}
const emptyState = () => ({ players: [], sessions: [], settings: { mode: 'rotasi', criterion: 'lama', present: [] } });
let state = emptyState();

function normalize(d) {
  const e = emptyState();
  if (!d || !Array.isArray(d.players)) return e;
  e.players = d.players.map(p => ({ id: p.id || uid(), name: String(p.name || '?'), active: p.active !== false }));
  e.sessions = (Array.isArray(d.sessions) ? d.sessions : []).map(s => ({
    id: s.id || uid(), ts: +s.ts || Date.now(), date: String(s.date || today()), place: String(s.place || ''),
    amount: Math.max(0, +s.amount || 0), payerId: s.payerId,
    participants: Array.isArray(s.participants) && s.participants.length ? s.participants : [s.payerId], note: String(s.note || '')
  }));
  const st = d.settings || {};
  e.settings = {
    mode: st.mode === 'saldo' ? 'saldo' : 'rotasi',
    criterion: st.criterion === 'total' ? 'total' : 'lama',
    present: Array.isArray(st.present) ? st.present : e.players.filter(p => p.active).map(p => p.id)
  };
  return e;
}

function setStatus(msg) { $('#status').textContent = `Penyimpanan: ${Store.adapter.name}${msg ? ' · ' + msg : ''}`; }
function commit() { Store.save(state).then(() => setStatus('tersimpan')).catch(err => setStatus('GAGAL menyimpan: ' + err.message)); }

const active = () => state.players.filter(p => p.active);
const nameOf = id => (state.players.find(p => p.id === id) || { name: '(dihapus)' }).name;
const sorted = () => [...state.sessions].sort((a, b) => a.date.localeCompare(b.date) || a.ts - b.ts); // lama → baru

/* ---------- 2. Perhitungan ---------- */
// Statistik tiap pemain dari seluruh riwayat sesi (urut kronologis)
function computeStats() {
  const st = {};
  state.players.forEach(p => { st[p.id] = { p, paidCount: 0, paidTotal: 0, since: 0, lastPaid: null, balance: 0 }; });
  sorted().forEach(s => {
    const parts = s.participants.includes(s.payerId) ? s.participants : [...s.participants, s.payerId];
    const share = s.amount / parts.length;               // patungan dibagi rata
    parts.forEach(id => { if (st[id]) { st[id].since++; st[id].balance -= share; } });
    const x = st[s.payerId];
    if (x) { x.paidCount++; x.paidTotal += s.amount; x.lastPaid = s.date; x.since = 0; x.balance += s.amount; }
  });
  Object.values(st).forEach(x => { x.balance = Math.round(x.balance); });
  return st;
}

// Urutan giliran bayar: hanya pemain aktif; yang ikut main hari ini ditaruh di atas
function rank() {
  const st = computeStats(), { mode, criterion, present } = state.settings;
  const rows = active().map(p => ({ ...st[p.id], present: present.includes(p.id) }));
  const byName = (a, b) => a.p.name.localeCompare(b.p.name, 'id');
  const never = r => (r.lastPaid === null ? 0 : 1);
  const cmp = mode === 'saldo'
    ? (a, b) => a.balance - b.balance || b.since - a.since || byName(a, b)
    : criterion === 'total'
      ? (a, b) => a.paidTotal - b.paidTotal || b.since - a.since || byName(a, b)
      : (a, b) => never(a) - never(b) || b.since - a.since || a.paidTotal - b.paidTotal || byName(a, b);
  rows.sort(cmp);
  return [...rows.filter(r => r.present), ...rows.filter(r => !r.present)];
}

function reason(r) {
  const { mode, criterion } = state.settings;
  if (mode === 'saldo') return `saldonya paling rendah di antara yang ikut main (${rp(r.balance)})`;
  if (criterion === 'total') return `total yang sudah dibayarnya paling kecil (${rp(r.paidTotal)} dari ${r.paidCount}× bayar)`;
  return r.lastPaid === null ? 'belum pernah bayar' : `sudah ${r.since} sesi main sejak bayar terakhir (${fmtDate(r.lastPaid)})`;
}

function howText() {
  const { mode, criterion } = state.settings;
  if (mode === 'saldo') return 'Tiap sesi dibagi rata ke semua yang ikut main. Saldo = uang yang sudah dibayarkan dikurangi bagian sendiri. Saldo paling minus (paling banyak berutang) bayar duluan.';
  return criterion === 'total'
    ? 'Urutan berdasarkan total uang yang pernah dibayar, dari yang paling kecil. Kalau seri, yang paling lama tidak bayar didahulukan.'
    : 'Yang belum pernah bayar didahulukan, lalu yang paling banyak sesi main sejak bayar terakhir. Kalau seri, yang total bayarnya lebih kecil didahulukan.';
}

// Saran pelunasan sederhana: yang berutang membayar ke yang berpiutang
function settle(st) {
  const cr = [], db = [];
  active().forEach(p => { const b = st[p.id].balance; if (b > 0) cr.push({ id: p.id, v: b }); else if (b < 0) db.push({ id: p.id, v: -b }); });
  cr.sort((a, b) => b.v - a.v); db.sort((a, b) => b.v - a.v);
  const out = []; let i = 0, j = 0;
  while (i < db.length && j < cr.length) {
    const x = Math.min(db[i].v, cr[j].v);
    out.push({ from: db[i].id, to: cr[j].id, v: x });
    db[i].v -= x; cr[j].v -= x;
    if (db[i].v <= 0) i++;
    if (cr[j].v <= 0) j++;
  }
  return out;
}

/* ---------- 3. Render ---------- */
function render() { renderSummary(); renderHero(); renderRank(); renderPlayers(); renderHistory(); }

function renderSummary() {
  const list = sorted(), last = list[list.length - 1];
  const total = list.reduce((a, s) => a + s.amount, 0);
  $('#summary').innerHTML = `
    <div class="panel p-3 min-w-0"><p class="text-xs text-ivory/60">Terakhir bayar</p>
      <p class="display font-bold truncate">${last ? esc(nameOf(last.payerId)) : '–'}</p>
      <p class="text-xs text-ivory/60 num">${last ? fmtDate(last.date) : 'belum ada sesi'}</p></div>
    <div class="panel p-3"><p class="text-xs text-ivory/60">Total sesi</p><p class="display text-2xl font-bold num">${list.length}</p></div>
    <div class="panel p-3 min-w-0"><p class="text-xs text-ivory/60">Total nominal</p><p class="display text-base sm:text-2xl font-bold num">${rp(total)}</p></div>`;
}

function renderHero() {
  const { mode, criterion } = state.settings;
  const top = rank().find(r => r.present);
  let body;
  if (!active().length) body = '<p class="text-ivory/70">Belum ada pemain. Tambahkan teman main di bagian Pemain di bawah.</p>';
  else if (!top) body = '<p class="text-ivory/70">Pilih dulu siapa saja yang ikut main hari ini (ketuk nama di bagian Pemain).</p>';
  else body = `
    <div class="flex items-center gap-4">
      <div class="ball"><span>${esc(top.p.name.charAt(0).toUpperCase())}</span></div>
      <div class="min-w-0"><p class="text-sm text-ivory/70">Giliran bayar berikutnya</p>
        <p class="display text-3xl sm:text-5xl font-bold truncate">${esc(top.p.name)}</p></div>
    </div>
    <p class="mt-3 text-sm text-ivory/80">Alasan: ${esc(reason(top))}.</p>`;
  $('#hero').innerHTML = `${body}
    <div class="mt-5 flex flex-wrap items-center gap-3">
      <div class="seg" role="group" aria-label="Mode rekomendasi">
        <button data-act="mode" data-v="rotasi" aria-pressed="${mode === 'rotasi'}">Rotasi adil</button>
        <button data-act="mode" data-v="saldo" aria-pressed="${mode === 'saldo'}">Saldo patungan</button>
      </div>
      ${mode === 'rotasi' ? `<select id="criterion" class="in !w-auto" aria-label="Kriteria rotasi">
        <option value="lama" ${criterion === 'lama' ? 'selected' : ''}>Paling lama tidak bayar</option>
        <option value="total" ${criterion === 'total' ? 'selected' : ''}>Paling sedikit total bayar</option></select>` : ''}
      <button class="btn btn-main sm:ml-auto" data-act="open-session">Catat sesi hari ini</button>
    </div>`;
}

function renderRank() {
  $('#how').textContent = howText();
  const rows = rank();
  if (!rows.length) { $('#rank').innerHTML = '<p class="text-sm text-ivory/60">Belum ada pemain.</p>'; $('#settle').innerHTML = ''; return; }
  let n = 0;
  $('#rank').innerHTML = `<table class="w-full text-sm num min-w-[30rem]">
    <thead><tr class="text-left text-ivory/60"><th class="py-1 pr-2 font-medium">#</th><th class="font-medium">Pemain</th>
      <th class="text-right font-medium">Sesi sejak bayar</th><th class="text-right font-medium">Total bayar</th><th class="text-right font-medium">Saldo</th></tr></thead>
    <tbody>${rows.map(r => `
      <tr class="border-t border-white/10 ${r.present ? '' : 'opacity-50'}">
        <td class="py-2 pr-2">${r.present ? ++n : '–'}</td>
        <td><span class="font-medium">${esc(r.p.name)}</span>
          <span class="block text-xs text-ivory/60">${r.lastPaid ? 'terakhir bayar ' + fmtDate(r.lastPaid) : 'belum pernah bayar'}${r.present ? '' : ' · tidak ikut'}</span></td>
        <td class="text-right">${r.since}</td>
        <td class="text-right">${rp(r.paidTotal)} <span class="text-ivory/50">(${r.paidCount}×)</span></td>
        <td class="text-right ${r.balance < 0 ? 'text-[#ff9b7a]' : 'text-chalk'}">${rp(r.balance)}</td>
      </tr>`).join('')}</tbody></table>`;

  const moves = settle(computeStats());
  $('#settle').innerHTML = state.settings.mode === 'saldo' ? `
    <h3 class="text-sm font-semibold mt-2">Kalau mau impas sekarang</h3>
    ${moves.length ? `<ul class="text-sm mt-1 space-y-1 num">${moves.map(m => `<li>${esc(nameOf(m.from))} transfer ${rp(m.v)} ke ${esc(nameOf(m.to))}</li>`).join('')}</ul>`
      : '<p class="text-sm text-ivory/60 mt-1">Semua saldo sudah impas.</p>'}` : '';
}

function renderPlayers() {
  const ps = active();
  $('#players').innerHTML = ps.length ? ps.map(p => `
    <span class="chip ${state.settings.present.includes(p.id) ? 'on' : ''}">
      <button type="button" data-act="toggle-present" data-id="${p.id}" aria-pressed="${state.settings.present.includes(p.id)}">${esc(p.name)}</button>
      <button type="button" class="x" data-act="del-player" data-id="${p.id}" aria-label="Hapus ${esc(p.name)}">×</button>
    </span>`).join('') : '<p class="text-sm text-ivory/60">Belum ada pemain.</p>';
}

function renderHistory() {
  const list = sorted().reverse();
  $('#history').innerHTML = list.length ? list.map(s => {
    const n = new Set([...s.participants, s.payerId]).size;
    return `<article class="panel p-4"><div class="flex justify-between gap-3">
      <div class="min-w-0">
        <p class="font-semibold">${fmtDate(s.date)}${s.place ? ' · ' + esc(s.place) : ''}</p>
        <p class="text-sm text-ivory/80">Dibayar <b>${esc(nameOf(s.payerId))}</b> · <span class="num">${rp(s.amount)}</span>
          <span class="text-ivory/60 num">(${rp(s.amount / n)}/orang, ${n} orang)</span></p>
        <p class="text-xs text-ivory/60 mt-1">Main: ${[...new Set([...s.participants, s.payerId])].map(i => esc(nameOf(i))).join(', ')}</p>
        ${s.note ? `<p class="text-sm mt-1 text-chalk">${esc(s.note)}</p>` : ''}
      </div>
      <button class="btn self-start" data-act="del-session" data-id="${s.id}" aria-label="Hapus sesi">Hapus</button>
    </div></article>`;
  }).join('') : '<p class="panel p-4 text-sm text-ivory/60">Belum ada sesi. Tekan "Catat sesi hari ini" setelah main.</p>';
}

/* ---------- 4. Event ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || b.tagName === 'SELECT') return;
  const a = b.dataset.act, id = b.dataset.id;
  if (a === 'mode') state.settings.mode = b.dataset.v;
  else if (a === 'toggle-present') {
    const s = state.settings.present;
    state.settings.present = s.includes(id) ? s.filter(x => x !== id) : [...s, id];
  } else if (a === 'del-player') {
    const p = state.players.find(x => x.id === id);
    const used = state.sessions.some(s => s.payerId === id || s.participants.includes(id));
    if (!used) {
      if (!confirm(`Hapus ${p.name}?`)) return;
      state.players = state.players.filter(x => x.id !== id);
    } else {
      if (!confirm(`${p.name} ada di riwayat sesi. Sembunyikan dari daftar? Riwayatnya tetap utuh.`)) return;
      p.active = false;
    }
    state.settings.present = state.settings.present.filter(x => x !== id);
  } else if (a === 'del-session') {
    if (!confirm('Hapus sesi ini dari riwayat?')) return;
    state.sessions = state.sessions.filter(s => s.id !== id);
  } else if (a === 'open-session') { openSession(); return; }
  else if (a === 'close-session') { $('#dlg').close(); return; }
  else return;
  commit(); render();
});

document.addEventListener('change', e => {
  if (e.target.id !== 'criterion') return;
  state.settings.criterion = e.target.value; commit(); render();
});

$('#player-form').addEventListener('submit', e => {
  e.preventDefault();
  const name = e.target.elements.name.value.trim();
  if (!name) return;
  const same = state.players.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (same && same.active) { alert(`${name} sudah ada di daftar.`); return; }
  if (same) { same.active = true; state.settings.present.push(same.id); }   // pemain yang dulu disembunyikan → aktif lagi
  else { const p = { id: uid(), name, active: true }; state.players.push(p); state.settings.present.push(p.id); }
  e.target.reset(); commit(); render();
});

/* ---------- 5. Form catat sesi ---------- */
function openSession() {
  const ps = active();
  if (!ps.length) { alert('Tambahkan pemain dulu.'); return; }
  const rows = rank(), top = rows.find(r => r.present) || rows[0];
  const last = sorted().slice(-1)[0];
  const el = $('#session-form').elements;
  el.date.value = today(); el.amount.value = ''; el.note.value = ''; el.place.value = last ? last.place : '';
  el.payer.innerHTML = ps.map(p => `<option value="${p.id}" ${p.id === top.p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  $('#sf-parts').innerHTML = ps.map(p => `<label class="flex items-center gap-2"><input type="checkbox" name="part" value="${p.id}" ${state.settings.present.includes(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('');
  $('#places').innerHTML = [...new Set(state.sessions.map(s => s.place).filter(Boolean))].map(p => `<option value="${esc(p)}">`).join('');
  $('#dlg').showModal();
}

$('#session-form').addEventListener('submit', e => {
  e.preventDefault();
  const el = e.target.elements, amount = Math.round(+el.amount.value);
  if (!(amount > 0)) { alert('Isi nominal lebih dari 0.'); return; }
  const payerId = el.payer.value;
  const parts = [...e.target.querySelectorAll('input[name=part]:checked')].map(i => i.value);
  if (!parts.includes(payerId)) parts.push(payerId);                    // yang bayar pasti ikut main
  state.sessions.push({ id: uid(), ts: Date.now(), date: el.date.value, place: el.place.value.trim(), amount, payerId, participants: parts, note: el.note.value.trim() });
  $('#dlg').close(); commit(); render();
});

/* ---------- 6. Export & import JSON ---------- */
$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `billiard-${today()}.json`;
  a.click(); URL.revokeObjectURL(a.href);
});
$('#btn-import').addEventListener('click', () => $('#file-import').click());
$('#file-import').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const d = JSON.parse(reader.result);
      if (!Array.isArray(d.players)) throw new Error('format salah');
      if (!confirm('Import akan MENGGANTI semua data sekarang. Lanjutkan?')) return;
      state = normalize(d); commit(); render();
    } catch (err) { alert('File tidak valid. Pakai file JSON hasil Export dari aplikasi ini.'); }
  };
  reader.readAsText(file);
  e.target.value = '';
});

/* ---------- 7. Mulai ---------- */
(async function init() {
  try { state = normalize(await Store.load()); setStatus(''); }
  catch (err) { state = emptyState(); setStatus('GAGAL memuat: ' + err.message); }
  render();
})();
