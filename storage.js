/* =========================================================
   storage.js — lapisan penyimpanan yang terpisah dari UI.

   Kontrak adapter (semua async):
     { name: string,
       load(): Promise<object|null>,   // kembalikan seluruh state, atau null jika kosong
       save(state): Promise<void> }    // simpan seluruh state

   Default: LocalAdapter (localStorage). Untuk sinkron antar HP,
   ganti adapter di bagian paling bawah file ini (lihat "CARA PINDAH").
   app.js hanya memanggil Store.load() dan Store.save(state).
   ========================================================= */
'use strict';

/* ---------- 1. localStorage (default, tanpa server) ---------- */
const LocalAdapter = {
  name: 'localStorage',
  key: 'billiard-giliran-bayar-v1',
  async load() {
    try { return JSON.parse(localStorage.getItem(this.key)); } catch (e) { return null; }
  },
  async save(state) {
    localStorage.setItem(this.key, JSON.stringify(state));
  }
};

/* ---------- 2. Supabase (REST, tanpa library) ----------
   Jalankan SQL ini sekali di Supabase → SQL Editor:

     create table billiard_state (
       id text primary key,
       data jsonb not null,
       updated_at timestamptz default now()
     );
     alter table billiard_state enable row level security;
     create policy "grup teman" on billiard_state for all using (true) with check (true);

   Catatan keamanan: policy di atas terbuka untuk siapa pun yang tahu URL + anon key
   + nama "room". Cukup untuk grup teman; jangan simpan data sensitif. */
function createSupabaseAdapter({ url, anonKey, room }) {
  const base = `${url}/rest/v1/billiard_state`;
  const headers = { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' };
  return {
    name: 'supabase:' + room,
    async load() {
      const r = await fetch(`${base}?id=eq.${encodeURIComponent(room)}&select=data`, { headers });
      if (!r.ok) throw new Error('Supabase load gagal (' + r.status + ')');
      const rows = await r.json();
      return rows.length ? rows[0].data : null;
    },
    async save(state) {
      const r = await fetch(base, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates' }, // upsert berdasarkan id
        body: JSON.stringify([{ id: room, data: state, updated_at: new Date().toISOString() }])
      });
      if (!r.ok) throw new Error('Supabase save gagal (' + r.status + ')');
    }
  };
}

/* ---------- 3. Firebase Realtime Database (REST, tanpa SDK) ----------
   Buat Realtime Database, lalu atur Rules sementara (grup teman), mis.:
     { "rules": { "rooms": { "$room": { ".read": true, ".write": true } } } }  */
function createFirebaseAdapter({ databaseUrl, room }) {
  const endpoint = `${databaseUrl.replace(/\/$/, '')}/rooms/${encodeURIComponent(room)}.json`;
  return {
    name: 'firebase:' + room,
    async load() {
      const r = await fetch(endpoint);
      if (!r.ok) throw new Error('Firebase load gagal (' + r.status + ')');
      return r.json(); // null jika belum ada data
    },
    async save(state) {
      const r = await fetch(endpoint, { method: 'PUT', body: JSON.stringify(state) });
      if (!r.ok) throw new Error('Firebase save gagal (' + r.status + ')');
    }
  };
}

/* ---------- 4. Store: satu pintu untuk app.js ---------- */
const Store = {
  adapter: LocalAdapter,
  use(adapter) { this.adapter = adapter; },
  load() { return this.adapter.load(); },
  async save(state) {
    // Jika memakai server, tetap simpan salinan lokal sebagai cadangan
    if (this.adapter !== LocalAdapter) LocalAdapter.save(state).catch(() => {});
    await this.adapter.save(state);
  }
};

/* CARA PINDAH ke Supabase / Firebase: hapus tanda komentar salah satu baris di bawah,
   isi kredensialnya, lalu semua HP yang memakai "room" yang sama akan berbagi data.

   Store.use(createSupabaseAdapter({ url: 'https://XXXX.supabase.co', anonKey: 'ANON_KEY', room: 'geng-billiard' }));
   Store.use(createFirebaseAdapter({ databaseUrl: 'https://XXXX-default-rtdb.firebaseio.com', room: 'geng-billiard' }));
*/
