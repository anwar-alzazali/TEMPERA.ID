/* ---------- LAPORAN ---------- */
VIEWS.laporan = async function () {
  $('#view').innerHTML = `
    <h2>Laporan</h2>
    <div class="bar"><select id="rPer">
      <option value="7">7 hari terakhir</option><option value="30" selected>30 hari terakhir</option>
      <option value="bulan">Bulan ini</option><option value="all">Semua waktu</option></select></div>
    <div id="rOut"><div class="empty">Memuat…</div></div>`;
  $('#rPer').addEventListener('change', loadLaporan);
  await loadLaporan();
};
async function loadLaporan() {
  const per = $('#rPer').value;
  let q = sb.from('orders').select('*').in('status', PAID_SET).limit(3000);
  const now = new Date();
  if (per === '7' || per === '30') q = q.gte('paid_at', new Date(now.getTime() - Number(per) * 86400000).toISOString());
  if (per === 'bulan') q = q.gte('paid_at', new Date(now.getFullYear(), now.getMonth(), 1).toISOString());
  const [o, f] = await Promise.all([q, sb.from('v_funnel').select('*')]);
  if (o.error) { $('#rOut').innerHTML = `<div class="empty">Gagal memuat: ${esc(o.error.message)}</div>`; return; }
  const rows = o.data || [];
  const sum = (arr, k) => arr.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const byDrv = {};
  rows.forEach((x) => { const k = earner(x) || '(belum ditentukan)'; (byDrv[k] = byDrv[k] || []).push(x); });
  const drvRows = Object.keys(byDrv).map((k) => `<tr><td>${esc(k === '(belum ditentukan)' ? k : driverName(k))}</td><td class="num">${byDrv[k].length}</td><td class="num">${rp(sum(byDrv[k], 'total'))}</td><td class="num">${rp(sum(byDrv[k], 'driver_earning'))}</td></tr>`).join('');
  const fun = (f.data || []).map((x) => `<tr><td>${esc(x.sumber === 'direct' ? 'Langsung dari web' : driverName(x.sumber))}</td><td class="num">${x.visit}</td><td class="num">${x.scan}</td><td class="num">${x.order_dibuat}</td><td class="num">${x.closing}</td><td class="num">${rp(x.omzet)}</td></tr>`).join('');
  $('#rOut').innerHTML = `
    <div class="stats">
      <div class="stat"><div class="v">${rows.length}</div><div class="l">Pesanan lunas</div></div>
      <div class="stat"><div class="v">${rp(sum(rows, 'total'))}</div><div class="l">Omzet</div></div>
      <div class="stat"><div class="v">${rp(sum(rows, 'admin_cut_amount'))}</div><div class="l">Potongan admin</div></div>
      <div class="stat"><div class="v">${rp(sum(rows, 'driver_earning'))}</div><div class="l">Pendapatan driver</div></div>
    </div>
    <div class="card" style="border:1px solid #a5f3fc;border-radius:12px;box-shadow:0 2px 8px rgba(8,145,178,.06);margin-bottom:14px"><h2>Per pembawa pesanan</h2><div class="tablewrap"><table>
      <thead><tr><th>Pembawa pesanan</th><th class="num">Trip</th><th class="num">Omzet</th><th class="num">Pendapatan</th></tr></thead>
      <tbody>${drvRows || '<tr><td colspan="4" class="empty">Belum ada data.</td></tr>'}</tbody></table></div>
      <div class="help" style="margin-top:8px">Pendapatan dicatat untuk yang membawa pesanan (pemilik link/QR). Bila driver itu melemparkan trip ke orang lain, pendapatan tetap di sini &mdash; pembagian dengan pelaksana adalah urusan mereka sendiri.</div></div>
    <div class="card"><h2>Kunjungan → closing (semua waktu)</h2><div class="tablewrap"><table>
      <thead><tr><th>Sumber</th><th class="num">Visit</th><th class="num">Scan</th><th class="num">Order dibuat</th><th class="num">Closing</th><th class="num">Omzet</th></tr></thead>
      <tbody>${fun || '<tr><td colspan="6" class="empty">Belum ada data.</td></tr>'}</tbody></table></div>
      <div class="help" style="margin-top:8px">Visit = hanya berkunjung. Scan = lewat link/QR driver. Closing = pesanan yang sudah dibayar.</div></div>`;
}

/* ---------- KAS ---------- */
const KAS_JENIS = { setoran_driver: 'Iuran kas', komisi_admin: 'Komisi admin (otomatis)', pengeluaran: 'Pengeluaran', lainnya: 'Pemasukan lain', angsuran_pinjaman: 'Angsuran pinjaman' };
let KAS_ROWS = [];
VIEWS.kas = async function () {
  const [kr, ir, br] = await Promise.all([
    sb.from('kas_transaksi').select('*').order('tanggal', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('iuran_khusus').select('id,judul').order('id', { ascending: true }),
    sb.from('iuran_khusus_bayar').select('id,iuran_id,jumlah,tanggal,kas_pending_id').order('tanggal', { ascending: true })
  ]);
  const gagal = kr.error || ir.error || br.error;
  if (gagal) { $('#view').innerHTML = `<div class="empty">Gagal memuat laporan kas: ${esc(gagal.message)}</div>`; return; }

  const transaksi = kr.data || [];
  const khusus = ir.data || [];
  const bayarKhusus = br.data || [];
  const judulPerId = new Map(khusus.map((x) => [String(x.id), x.judul || 'Iuran khusus tanpa judul']));
  const judulKhusus = [...new Set(khusus.map((x) => x.judul || 'Iuran khusus tanpa judul'))];
  const idKasPending = new Set(transaksi.filter((x) => x.kas_pending_id).map((x) => String(x.kas_pending_id)));
  let saldo = 0;
  KAS_ROWS = transaksi.map((r) => { saldo += Number(r.jumlah) || 0; return { ...r, saldoSaat: saldo }; }).reverse();
  const totalMasuk = transaksi.filter((r) => Number(r.jumlah) > 0).reduce((a, r) => a + Number(r.jumlah), 0)
    + bayarKhusus.filter((r) => !r.kas_pending_id || !idKasPending.has(String(r.kas_pending_id))).reduce((a, r) => a + Number(r.jumlah || 0), 0);
  const totalKeluar = transaksi.filter((r) => Number(r.jumlah) < 0).reduce((a, r) => a + Number(r.jumlah), 0);
  const perBulan = new Map();
  const ambil = (tanggal) => {
    const m = String(tanggal || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(m)) return null;
    if (!perBulan.has(m)) perBulan.set(m, { kas: 0, lain: 0, khusus: {}, keluar: 0, rincianKeluar: {} });
    return perBulan.get(m);
  };
  transaksi.forEach((r) => {
    const x = ambil(r.tanggal); if (!x) return;
    const n = Number(r.jumlah) || 0;
    if (n > 0 && r.jenis === 'setoran_driver') x.kas += n;
    else if (n > 0) x.lain += n;
    else if (n < 0) {
      const v = Math.abs(n); x.keluar += v;
      const ket = (r.keterangan || 'Pengeluaran tanpa keterangan').trim();
      x.rincianKeluar[ket] = (x.rincianKeluar[ket] || 0) + v;
    }
  });
  bayarKhusus.forEach((r) => {
    if (r.kas_pending_id && idKasPending.has(String(r.kas_pending_id))) return;
    const x = ambil(r.tanggal); if (!x) return;
    const judul = judulPerId.get(String(r.iuran_id)) || 'Iuran khusus lainnya';
    x.khusus[judul] = (x.khusus[judul] || 0) + (Number(r.jumlah) || 0);
  });
  const bulan = [...perBulan.keys()].sort();
  let saldoBerjalan = 0;
  bulan.forEach((b) => {
    const x = perBulan.get(b);
    const masuk = x.kas + x.lain + Object.values(x.khusus).reduce((a, n) => a + n, 0);
    saldoBerjalan += masuk - x.keluar;
    x.masuk = masuk; x.surplus = masuk - x.keluar; x.saldoAkhir = saldoBerjalan;
  });
  const kasLink = (S.siteUrl && S.kasToken) ? `${S.siteUrl}/kas.html?t=${S.kasToken}` : '';
  let halaman = 0;
  const ukuran = 6;
  const bulanTerpilih = () => {
    const dari = $('#kasDari').value;
    const sampai = $('#kasSampai').value;
    return bulan.filter((b) => (!dari || b >= dari) && (!sampai || b <= sampai));
  };
  const renderRingkasan = () => {
    const bulanFilter = bulanTerpilih();
    const jumlahHalaman = Math.max(1, Math.ceil(bulanFilter.length / ukuran));
    halaman = Math.min(halaman, jumlahHalaman - 1);
    const tampil = bulanFilter.slice(Math.max(0, bulanFilter.length - (halaman + 1) * ukuran), bulanFilter.length - halaman * ukuran).reverse();
    const kolomKhusus = judulKhusus.map((j) => `<th class="num">${esc(j)}</th>`).join('');
    const rows = tampil.map((b) => {
      const x = perBulan.get(b);
      const rincian = Object.entries(x.rincianKeluar).sort((a, c) => c[1] - a[1]).map(([k, n]) => `<div class="small">${esc(k)}: ${rp(n)}</div>`).join('') || '—';
      return `<tr><td class="kas-bulan-label" style="text-align:center!important;font-size:17px;font-weight:800;padding:13px 8px;background:#ecfeff"><b style="display:inline-block;background:#0e7490;color:#ffffff;border:1px solid #0891b2;border-radius:10px;padding:8px 14px;letter-spacing:.2px;box-shadow:0 2px 5px rgba(8,145,178,.18)">${esc(new Date(b + '-15T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }))}</b></td>
        <td class="num">${rp(x.kas)}</td>${judulKhusus.map((j) => `<td class="num">${rp(x.khusus[j] || 0)}</td>`).join('')}
        <td class="num">${rp(x.lain)}</td><td>${rincian}</td><td class="num">${rp(x.keluar)}</td>
        <td class="num" style="color:${x.surplus < 0 ? 'var(--danger)' : '#166534'};font-weight:700">${rp(x.surplus)}</td><td class="num"><b>${rp(x.saldoAkhir)}</b></td></tr>`;
    }).join('');
    $('#kasRingkasan').innerHTML = `<div class="tablewrap"><table style="min-width:${680 + judulKhusus.length * 125}px">
      <thead><tr><th>Bulan</th><th class="num">Iuran kas</th>${kolomKhusus}<th class="num">Pemasukan lain</th><th>Rincian pengeluaran</th><th class="num">Total keluar</th><th class="num">Surplus / defisit</th><th class="num">Saldo akhir</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="${7 + judulKhusus.length}" class="empty">Belum ada pemasukan atau pengeluaran.</td></tr>`}</tbody></table></div>
      <div class="bar" style="justify-content:space-between;align-items:center;margin-top:10px">
        <span class="small">Menampilkan ${tampil.length ? tampil.length + ' bulan' : '0 bulan'} dari ${bulanFilter.length} bulan terpilih · Halaman ${halaman + 1} dari ${jumlahHalaman}</span>
        <div class="mbtns"><button class="btn ghost sm" type="button" id="kasLebihBaru" ${halaman === 0 ? 'disabled' : ''}>Lebih baru</button>
        <button class="btn ghost sm" type="button" id="kasLebihLama" ${(halaman + 1) * ukuran >= bulanFilter.length ? 'disabled' : ''}>Lebih lama</button></div></div>`;
    $('#kasLebihBaru').addEventListener('click', () => { halaman = Math.max(0, halaman - 1); renderRingkasan(); });
    $('#kasLebihLama').addEventListener('click', () => { halaman++; renderRingkasan(); });
  };

  $('#view').innerHTML = `
    <div class="bar" style="justify-content:space-between;align-items:center"><h2 style="margin:0">Kas</h2><button class="btn" id="btnKasNew" type="button">+ Tambah</button></div>
    <div class="stats">
      <div class="stat"><div class="v">${rp(saldo)}</div><div class="l">Saldo kas saat ini (buku kas)</div></div>
      <div class="stat"><div class="v">${rp(totalMasuk)}</div><div class="l">Total pemasukan tercatat</div></div>
      <div class="stat"><div class="v">${rp(Math.abs(totalKeluar))}</div><div class="l">Total pengeluaran</div></div>
      <div class="stat"><div class="v">${bulan.length}</div><div class="l">Bulan dengan aktivitas</div></div>
    </div>
    <div class="card" style="margin-bottom:14px">
      <h2>Link kas untuk anggota</h2>
      <div class="mbtns" style="justify-content:flex-start">
        ${kasLink ? `<button class="btn ghost sm" type="button" data-copy="${esc(kasLink)}">Salin link</button><a class="btn ghost sm" href="${esc(kasLink)}" target="_blank" rel="noopener" style="text-decoration:none">Buka</a>` : '<span class="small">Alamat situs belum diisi di Pengaturan (site_url)</span>'}
        <button class="btn ghost sm" type="button" id="btnKasRotate">Ganti token</button>
      </div>
      <div class="help" style="margin-top:8px">Satu link sama untuk semua anggota — semua orang melihat pembukuan yang sama. Ganti token akan mematikan link lama.</div>
    </div>
    <div class="card" style="border:1px solid #a5f3fc;border-radius:12px;box-shadow:0 2px 8px rgba(8,145,178,.06)"><h2>Ringkasan kas per bulan</h2>
      <div class="help" style="margin-bottom:10px">Pilih rentang bulan yang ingin dilihat. Kosongkan salah satu atau kedua tanggal untuk rentang terbuka. Saldo akhir tetap merupakan saldo kumulatif buku kas.</div>
      <div class="row2" style="margin-bottom:12px"><label>Dari bulan<input id="kasDari" type="month"></label><label>Sampai bulan<input id="kasSampai" type="month"></label><button class="btn ghost sm" type="button" id="kasResetRentang">Tampilkan semua</button></div>
      <div id="kasRingkasan"><div class="empty">Memuat…</div></div></div>`;
  $('#kasDari').addEventListener('change', () => { halaman = 0; if ($('#kasSampai').value && $('#kasDari').value > $('#kasSampai').value) $('#kasSampai').value = $('#kasDari').value; renderRingkasan(); });
  $('#kasSampai').addEventListener('change', () => { halaman = 0; if ($('#kasDari').value && $('#kasSampai').value < $('#kasDari').value) $('#kasDari').value = $('#kasSampai').value; renderRingkasan(); });
  $('#kasResetRentang').addEventListener('click', () => { $('#kasDari').value = ''; $('#kasSampai').value = ''; halaman = 0; renderRingkasan(); });
  renderRingkasan();
  $('#btnKasNew').addEventListener('click', openKasForm);
  $('#btnKasRotate').addEventListener('click', async () => {
    if (!confirm('Ganti token link kas? Link lama akan langsung berhenti berfungsi, jadi anggota perlu link barunya.')) return;
    const r = await sb.rpc('rotate_kas_token');
    if (r.error) { toast(r.error.message, true); return; }
    S.kasToken = r.data;
    toast('Token diganti. Bagikan link kas yang baru ke anggota.');
    nav('kas');
  });
};

function openKasForm() {
  const drOpts = S.drivers.map((d) => `<option value="${esc(d.slug)}">${esc(d.name)}</option>`).join('');
  const today = new Date().toISOString().slice(0, 10);
  openModal(`
    <h2>Tambah transaksi kas</h2>
    <div class="fgrid">
      <div><label>Jenis<select id="kJenis">
        <option value="setoran_driver">Setoran driver (masuk)</option>
        <option value="pengeluaran">Pengeluaran (keluar)</option>
        <option value="lainnya">Lainnya (masuk)</option>
      </select></label></div>
      <div><label>Tanggal<input id="kTanggal" type="date" value="${today}"></label></div>
      <div id="kDriverWrap"><label>Driver<select id="kDriver">${drOpts}</select></label></div>
      <div><label>Jumlah (Rp)<input id="kJumlah" type="number" step="any" placeholder="mis. 50000"></label></div>
      <div class="full"><label>Keterangan<input id="kKet" type="text" placeholder="mis. Setoran kas bulan Oktober"></label></div>
    </div>
    <div class="mbtns">
      <button class="btn ghost" id="kCancel" type="button">Batal</button>
      <button class="btn" id="kSave" type="button">Simpan</button>
    </div>`);
  const jenisSel = $('#kJenis');
  const toggleDriver = () => { $('#kDriverWrap').style.display = jenisSel.value === 'setoran_driver' ? '' : 'none'; };
  jenisSel.addEventListener('change', toggleDriver); toggleDriver();
  $('#kCancel').addEventListener('click', closeModal);
  $('#kSave').addEventListener('click', async () => {
    const jenis = jenisSel.value;
    const tanggal = $('#kTanggal').value || today;
    let jumlah = Number($('#kJumlah').value);
    const keterangan = $('#kKet').value.trim();
    const driver_slug = jenis === 'setoran_driver' ? ($('#kDriver').value || null) : null;
    if (!jumlah || jumlah <= 0) { toast('Jumlah harus lebih dari 0', true); return; }
    if (jenis === 'setoran_driver' && !driver_slug) { toast('Pilih drivernya', true); return; }
    if (jenis === 'pengeluaran') jumlah = -Math.abs(jumlah);
    const r = await sb.from('kas_transaksi').insert({ jenis, tanggal, jumlah, keterangan: keterangan || null, driver_slug });
    if (r.error) { toast(r.error.message, true); return; }
    toast('Tersimpan'); closeModal(); nav('kas');
  });
}
