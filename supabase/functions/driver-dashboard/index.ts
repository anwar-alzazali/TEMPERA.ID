// Edge Function: driver-dashboard  (103_driver-dashboard-v4.ts) -- data untuk mitra.html
// v4: + iuran kas (rekap semua anggota per bulan, tunggakan, link bayar ke kas-bayar.html), iuran khusus, peringatan.
// v3 (Fase C): + status sudah/belum dibayar admin per pesanan & total belum dibayar.
// v2 (Fase B): + link/QR referral, trafik scan QR vs klik link, kunjungan web pusat (jumlah saja), laporan kas bersama.
// POST {token}. Token dicek sama persis seperti di driver-auth (hash, masa berlaku, versi sesi, driver aktif).
// Mengembalikan HANYA data driver itu sendiri:
//  - trip mendatang yang ia JALANKAN (assigned_driver = dia, atau belum ditugaskan & pesanan dari link-nya)
//  - riwayat & pendapatan yang ia PEROLEH (pembawa pesanan = dia; kalau pesanan langsung dari web, yang ditugaskan)
//    -> aturan sama dengan Laporan di panel. Nomor WA pelanggan di riwayat disamarkan.
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const jawab = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const PAID = ['dp_paid', 'paid', 'confirmed', 'completed'];

async function dbJson(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
  if (!r.ok) throw new Error(`db ${r.status} ${path.split('?')[0]}: ${await r.text()}`);``
  return r.json();
}
// Hitung jumlah baris tanpa mengambil datanya (header Content-Range dari PostgREST)
async function hitung(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}&select=id&limit=1`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, Prefer: 'count=exact' } });
  if (!r.ok) throw new Error(`db ${r.status}`);
  const n = Number(String(r.headers.get('content-range') ?? '').split('/')[1]);
  return Number.isFinite(n) ? n : 0;
}
async function rpc(fn: string, body: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`rpc ${fn} ${r.status}`);
  return r.json();
}
async function sha256(s: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const e = encodeURIComponent;
const samarkan = (n: unknown) => { const s = String(n ?? ''); if (!s) return ''; return s.length > 7 ? s.slice(0, 4) + '••••' + s.slice(-3) : '••••' + s.slice(-2); };
const hariIniWIB = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

async function sesi(token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const s = (await dbJson(`driver_sessions?select=id,driver_slug,session_version,expires_at&token_hash=eq.${await sha256(token)}&limit=1`))[0];
  if (!s || Date.parse(s.expires_at) <= Date.now()) return null;
  const a = (await dbJson(`driver_auth?select=pin_hash,session_version&driver_slug=eq.${e(s.driver_slug)}&limit=1`))[0];
  if (!a || !a.pin_hash || a.session_version !== s.session_version) return null;
  const d = (await dbJson(`drivers?select=slug,name,driver_code,photo_url,plate,vehicle_type,is_active&slug=eq.${e(s.driver_slug)}&limit=1`))[0];
  if (!d || d.is_active === false) return null;
  return d;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jawab({ ok: false, error: 'Metode tidak didukung' }, 405);
  try {
    const b = await req.json().catch(() => ({}));
    const d = await sesi(b?.token);
    if (!d) return jawab({ ok: false, error: 'Sesi berakhir. Silakan masuk lagi.', keluar: true }, 401);
    const slug = e(d.slug), today = hariIniWIB();
    const set = await dbJson(`app_settings?select=key,value&key=eq.site_url`);
    const site = String(set?.[0]?.value ?? '').replace(/\/+$/, '');

    const kolomTrip = 'order_id,invoice_no,status,customer_name,customer_wa,fleet_name,trip_date,trip_time,pax,pickup_note,destinations,payment_mode,total,dp_amount,driver_earning,sj_no,sj_token,driver_slug,assigned_driver';
    const trips = await dbJson(`orders?select=${kolomTrip}&status=in.(dp_paid,paid,confirmed)&trip_date=gte.${today}`
      + `&or=(assigned_driver.eq.${slug},and(assigned_driver.is.null,driver_slug.eq.${slug}))&order=trip_date.asc,trip_time.asc&limit=50`);
    const kolomRiwayat = 'order_id,invoice_no,status,customer_name,customer_wa,fleet_name,trip_date,total,admin_cut_amount,driver_earning,payment_mode,dp_amount,driver_slug,assigned_driver,driver_paid_at,driver_paid_amount';
    const riwayat = await dbJson(`orders?select=${kolomRiwayat}&status=in.(${PAID.join(',')})`
      + `&or=(driver_slug.eq.${slug},and(driver_slug.is.null,assigned_driver.eq.${slug}))&order=trip_date.desc&limit=200`);

    // ---- Fase B: referral, trafik, web pusat, kas ----
    const sejak = (hari: number) => e(new Date(Date.now() - hari * 86400000).toISOString());
    const awalHariIni = e(`${today}T00:00:00+07:00`);
    const lewatLink = 'or=(via.eq.link,via.is.null)';   // QR lama (tanpa penanda) dihitung sebagai link
    const [qr30, link30, qrAll, linkAll, psn30, cls30, psnAll, clsAll, pusatHari, pusat7, pusat30] = await Promise.all([
      hitung(`traffic?kind=eq.scan&driver_slug=eq.${slug}&via=eq.qr&created_at=gte.${sejak(30)}`),
      hitung(`traffic?kind=eq.scan&driver_slug=eq.${slug}&${lewatLink}&created_at=gte.${sejak(30)}`),
      hitung(`traffic?kind=eq.scan&driver_slug=eq.${slug}&via=eq.qr`),
      hitung(`traffic?kind=eq.scan&driver_slug=eq.${slug}&${lewatLink}`),
      hitung(`orders?driver_slug=eq.${slug}&created_at=gte.${sejak(30)}`),
      hitung(`orders?driver_slug=eq.${slug}&status=in.(${PAID.join(',')})&created_at=gte.${sejak(30)}`),
      hitung(`orders?driver_slug=eq.${slug}`),
      hitung(`orders?driver_slug=eq.${slug}&status=in.(${PAID.join(',')})`),
      hitung(`traffic?kind=eq.visit&driver_slug=is.null&created_at=gte.${awalHariIni}`),
      hitung(`traffic?kind=eq.visit&driver_slug=is.null&created_at=gte.${sejak(7)}`),
      hitung(`traffic?kind=eq.visit&driver_slug=is.null&created_at=gte.${sejak(30)}`),
    ]);
    const kasRows = await dbJson('kas_transaksi?select=tanggal,jenis,driver_slug,jumlah,keterangan,created_at&order=tanggal.asc,created_at.asc&limit=10000');
    const namaDriver: Record<string, string> = {};
    (await dbJson('drivers?select=slug,name')).forEach((x: any) => { namaDriver[x.slug] = x.name; });
    let saldo = 0, masuk = 0, keluar = 0, setoranku = 0;
    const kasList = kasRows.map((k: any) => {
      const j = Number(k.jumlah) || 0; saldo += j;
      if (j > 0) masuk += j; else keluar += -j;
      if (k.jenis === 'setoran_driver' && k.driver_slug === d.slug) setoranku += j;
      return { tanggal: k.tanggal, jenis: k.jenis, nama: k.driver_slug ? (namaDriver[k.driver_slug] ?? k.driver_slug) : null, keterangan: k.keterangan, jumlah: j, saldo };
    }).reverse().slice(0, 200);

    // Fase C: yang dibayar admin ke pembawa pesanan (rumus sama dengan fungsi admin_tandai_dibayar)
    const hutang = (o: any) => (o.payment_mode === 'dp' ? Math.round(Number(o.dp_amount || 0)) - Number(o.admin_cut_amount || 0) : Number(o.driver_earning || 0));
    const belum = riwayat.filter((o: any) => !o.driver_paid_at);
    // ---- Iuran kas & iuran khusus (SQL 98) ----
    const bulanIni = today.slice(0, 7);
    const bulanLalu = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 15)).toISOString().slice(0, 7);
    let iuran: any = null;
    try {
      const rk = await rpc('rekap_iuran', { p_slug: null });
      const per: Record<string, any> = {};
      for (const r of rk) {
        const b = String(r.bulan).slice(0, 7);
        const x = (per[r.driver_slug] ||= { slug: r.driver_slug, nama: r.nama, kode: r.kode, bulan: {}, tunggakan: 0, dimuka: 0 });
        x.bulan[b] = { tagihan: r.tagihan, terbayar: r.terbayar };
        if (b <= bulanIni) x.tunggakan += Math.max(0, r.tagihan - r.terbayar); else if (r.terbayar > 0) x.dimuka++;
      }
      const semuaBulan = [...new Set(rk.map((r: any) => String(r.bulan).slice(0, 7)))].filter((b) => b <= bulanIni).sort();
      const kolom = semuaBulan.slice(-6);
      const anggota = Object.values(per).map((x: any) => ({
        nama: x.nama, kode: x.kode, saya: x.slug === d.slug, tunggakan: x.tunggakan, dimuka: x.dimuka,
        status: kolom.map((b) => { const v = x.bulan[b]; if (!v) return '-'; return v.terbayar >= v.tagihan ? 'lunas' : v.terbayar > 0 ? 'sebagian' : 'belum'; }),
      }));
      const saya = per[d.slug] ?? null;
      const stat = (b: string) => { const v = saya?.bulan[b]; return v ? { tagihan: v.tagihan, sisa: Math.max(0, v.tagihan - v.terbayar) } : null; };
      // iuran khusus aktif: status semua peserta (transparan) + milik saya
      const iurs = await dbJson('iuran_khusus?select=id,judul,keterangan,batas&status=eq.aktif&order=id.asc');
      let khusus: any[] = [];
      if (iurs.length) {
        const ids = iurs.map((i: any) => i.id).join(',');
        const pes = await dbJson(`iuran_khusus_peserta?select=iuran_id,driver_slug,nominal&iuran_id=in.(${ids})`);
        const bay = await dbJson(`iuran_khusus_bayar?select=iuran_id,driver_slug,jumlah&iuran_id=in.(${ids})`);
        const nm: Record<string, string> = {};
        (await dbJson('drivers?select=slug,name,driver_code')).forEach((x: any) => { nm[x.slug] = x.name; });
        khusus = iurs.map((i: any) => {
          const peserta = pes.filter((p: any) => p.iuran_id === i.id).map((p: any) => {
            const terbayar = bay.filter((b: any) => b.iuran_id === i.id && b.driver_slug === p.driver_slug).reduce((a: number, b: any) => a + b.jumlah, 0);
            return { nama: nm[p.driver_slug] ?? p.driver_slug, saya: p.driver_slug === d.slug, nominal: p.nominal, terbayar, sisa: Math.max(0, p.nominal - terbayar) };
          }).sort((a: any, b: any) => (a.sisa > 0 ? 0 : 1) - (b.sisa > 0 ? 0 : 1) || String(a.nama).localeCompare(String(b.nama)));
          return { id: i.id, judul: i.judul, keterangan: i.keterangan, batas: i.batas, target: peserta.reduce((a: number, p: any) => a + p.nominal, 0),
                   terkumpul: peserta.reduce((a: number, p: any) => a + Math.min(p.terbayar, p.nominal), 0), peserta, saya: peserta.find((p: any) => p.saya) ?? null };
        });
      }
      const portal = (await dbJson(`driver_portal?select=token&driver_slug=eq.${slug}&limit=1`))[0];
      // Pinjaman kas milik mitra yang sedang masuk; saldo dihitung dari seluruh cicilan tercatat.
      const pinjamanRows = await dbJson(`kas_pinjaman?select=id,jumlah,tanggal,keterangan&driver_slug=eq.${slug}&order=tanggal.asc,created_at.asc`);
      const pinjamanIds = pinjamanRows.map((p: any) => p.id);
      const cicilanRows = pinjamanIds.length
        ? await dbJson(`kas_pinjaman_cicilan?select=pinjaman_id,jumlah&pinjaman_id=in.(${pinjamanIds.join(',')})`)
        : [];
      const pinjaman = pinjamanRows.map((p: any) => {
        const terbayar = cicilanRows.filter((c: any) => c.pinjaman_id === p.id).reduce((a: number, c: any) => a + Number(c.jumlah || 0), 0);
        return { id: p.id, tanggal: p.tanggal, keterangan: p.keterangan, jumlah: Number(p.jumlah || 0), terbayar, sisa: Math.max(0, Number(p.jumlah || 0) - terbayar) };
      }).filter((p: any) => p.sisa > 0);
      iuran = {
        link_bayar: site && portal?.token ? `${site}/kas-bayar.html?t=${portal.token}` : '',
        kolom, anggota, saya_bebas: !saya,
        peringatan: {
          bulan_ini: bulanIni, bulan_lalu: bulanLalu, ini: stat(bulanIni), lalu: stat(bulanLalu), total_tunggakan: saya?.tunggakan ?? 0,
          khusus: khusus.filter((k: any) => k.saya && k.saya.sisa > 0).map((k: any) => ({ id: k.id, judul: k.judul, sisa: k.saya.sisa, batas: k.batas })),
          pinjaman, total_pinjaman: pinjaman.reduce((a: number, p: any) => a + p.sisa, 0),
        },
        khusus,
      };
    } catch (err) { console.error('iuran:', err); }

    const bulan = today.slice(0, 7);
    const ringkas = (rows: any[]) => ({ trip: rows.length, pendapatan: rows.reduce((a, x) => a + (Number(x.driver_earning) || 0), 0), omzet: rows.reduce((a, x) => a + (Number(x.total) || 0), 0) });
    return jawab({
      ok: true,
      driver: { nama: d.name, kode: d.driver_code, foto: d.photo_url, plat: d.plate, kendaraan: d.vehicle_type, slug: d.slug },
      trip_mendatang: trips.map((o: any) => ({
        order_id: o.order_id, invoice_no: o.invoice_no, status: o.status,
        pelanggan: o.customer_name, wa: o.customer_wa, armada: o.fleet_name,
        tanggal: o.trip_date, jam: o.trip_time, peserta: o.pax, jemput: o.pickup_note, destinasi: o.destinations,
        dp: o.payment_mode === 'dp', total: o.total,
        tagih_tunai: o.payment_mode === 'dp' ? Math.max(0, Number(o.total) - Number(o.dp_amount || 0)) : 0,
        surat_jalan: site && o.sj_no && o.sj_token ? `${site}/surat-jalan.html?t=${o.sj_token}` : '',
        dari_link_lain: !!(o.driver_slug && o.driver_slug !== d.slug),
      })),
      riwayat: riwayat.map((o: any) => ({
        order_id: o.order_id, invoice_no: o.invoice_no, status: o.status, tanggal: o.trip_date,
        pelanggan: o.customer_name, wa: samarkan(o.customer_wa), armada: o.fleet_name,
        total: o.total, potongan: o.admin_cut_amount, pendapatan: o.driver_earning, dp: o.payment_mode === 'dp',
        dijalankan_lain: !!(o.assigned_driver && o.assigned_driver !== d.slug),
        dibayar: !!o.driver_paid_at, dibayar_pada: o.driver_paid_at, bayar_admin: o.driver_paid_at ? Number(o.driver_paid_amount) : hutang(o),
      })),
      belum_dibayar: { pesanan: belum.length, jumlah: belum.reduce((a: number, o: any) => a + hutang(o), 0) },
      referral: site ? { link: `${site}/?r=${d.slug}`, link_qr: `${site}/?r=${d.slug}&s=qr` } : null,
      trafik: { hari30: { qr: qr30, link: link30, pesanan: psn30, closing: cls30 }, semua: { qr: qrAll, link: linkAll, pesanan: psnAll, closing: clsAll } },
      web_pusat: { hari_ini: pusatHari, hari7: pusat7, hari30: pusat30 },
      kas: { saldo, masuk, keluar, setoranku, transaksi: kasList },
      iuran,
      ringkasan: { bulan_ini: ringkas(riwayat.filter((o: any) => String(o.trip_date || '').startsWith(bulan))), semua: ringkas(riwayat) },
    });
  } catch (err) {
    console.error('driver-dashboard error', err);
    return jawab({ ok: false, error: 'Terjadi gangguan di server. Coba lagi sebentar lagi.' }, 500);
  }
});
