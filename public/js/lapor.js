"use strict";
// Halaman Lapor: warga mengirim kondisi terbaru sebuah titik jalan provinsi, lengkap dengan foto.
// Alur: pilih titik di peta (atau lokasi saya) -> server mencari segmen jalan provinsi terdekat (/api/titik-ruas)
// -> isi jenis laporan, kondisi, kerusakan, foto -> POST /api/laporan. Foto diperkecil dan dibuang metadatanya
// (EXIF, termasuk lokasi GPS) di browser sebelum dikirim.

const $ = (id) => document.getElementById(id);
const L_ = { titik: null, ruas: null, foto: [], penanda: null, peta: null };
const MAKS_FOTO = 3;
const KERUSAKAN = [
  ["lubang", "Lubang"], ["retak", "Retak"], ["bergelombang", "Bergelombang"], ["amblas", "Amblas / turun"],
  ["aspal_terkelupas", "Aspal terkelupas"], ["genangan", "Genangan / banjir"], ["longsor", "Longsor di badan jalan"], ["lainnya", "Lainnya"],
];
const NAMA_JENIS = { sudah_diperbaiki: "Sudah diperbaiki", sedang_diperbaiki: "Sedang diperbaiki", masih_rusak: "Masih rusak", kerusakan_baru: "Kerusakan baru" };
const tglId = (s) => new Date(s + (s.length === 10 ? "T00:00:00" : "")).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
const hariIni = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };

// ---------------------------------------------------------------- peta pemilih lokasi
function siapkanPeta() {
  const p = PETA_DASAR.osm;
  L_.peta = L.map("petaLapor", { minZoom: 7, maxZoom: 19 }).setView([-6.92, 107.6], 9);
  L.tileLayer(p.url, p.opsi).addTo(L_.peta);
  const r = L.canvas({ padding: 0.3, tolerance: 6 });
  api("/api/segmen").then((data) => {
    L.geoJSON(data, {
      renderer: r,
      style: (f) => ({ color: INFO[f.properties.kondisi].warna, weight: 3.5, opacity: 0.9 }),
      onEachFeature: (f, l) => l.bindTooltip(`${esc(f.properties.nm_ruas)}<br>${f.properties.kondisi}`, { sticky: true, className: "tip" }),
    }).on("click", (e) => pilihTitik(e.latlng.lat, e.latlng.lng)).addTo(L_.peta);
  }).catch(() => {});
  L_.peta.on("click", (e) => pilihTitik(e.latlng.lat, e.latlng.lng));
}

async function pilihTitik(lat, lng, { geser = false } = {}) {
  const info = $("infoRuas");
  info.hidden = false;
  info.innerHTML = '<p class="bantu">Mencari ruas jalan provinsi terdekat…</p>';
  try {
    const r = await api("/api/titik-ruas", { lat: lat.toFixed(6), lng: lng.toFixed(6) });
    if (!r) throw new Error("Ruas jalan tidak ditemukan.");
    // titik ditempelkan ke badan jalan bila cukup dekat, supaya laporan tepat di ruasnya
    const dekat = r.jarak_m <= 300;
    const t = dekat ? { lat: +r.lat_jalan, lng: +r.lng_jalan } : { lat, lng };
    L_.titik = dekat ? t : null;
    L_.ruas = dekat ? r : null;
    if (L_.penanda) L_.peta.removeLayer(L_.penanda);
    L_.penanda = L.circleMarker([t.lat, t.lng], { radius: 9, color: "#FFFFFF", weight: 3, fillColor: dekat ? "#1E88E5" : "#D63A2F", fillOpacity: 1 }).addTo(L_.peta);
    if (geser) L_.peta.setView([t.lat, t.lng], Math.max(L_.peta.getZoom(), 15));
    const k = INFO[r.kondisi];
    info.className = `info-ruas ${dekat ? "" : "jauh"}`;
    info.innerHTML = dekat
      ? `<p class="judul-ruas"><b>${esc(r.nm_ruas)}</b><span>${esc(judul(r.kab_kota))} · Km ${fmt(r.km_awal, 1)}–${fmt(r.km_akhir, 1)}</span></p>
         <p>Kondisi menurut survei Jan 2021: <span class="chip" style="background:${k.warna};color:${k.teks}">${k.nama}</span> IRI ${fmt(r.nilai_iri, 1)} m/km</p>
         <p>${r.perbaikan_terakhir ? `Catatan perbaikan DBMPR terakhir: <b>${tglId(r.perbaikan_terakhir)}</b>.` : "Belum ada catatan perbaikan DBMPR (2021–2023) di segmen ini."}</p>
         <p class="bantu">Titik ditempelkan ke badan jalan terdekat (${r.jarak_m} m dari klik).</p>`
      : `<p><b>Titik terlalu jauh dari jalan provinsi</b> (${fmt(r.jarak_m, 0)} m). Ruas terdekat: ${esc(r.nm_ruas)}.
         Laporan hanya untuk jalan provinsi; klik garis berwarna di peta.</p>`;
  } catch (e) {
    L_.titik = null; L_.ruas = null;
    info.innerHTML = `<p class="galat-form">${esc(e.message)}</p>`;
  }
}

function lokasiSaya() {
  const st = $("statusLokasi");
  if (!navigator.geolocation) { st.textContent = "Browser tidak mendukung lokasi."; return; }
  st.textContent = "Mencari lokasimu…";
  navigator.geolocation.getCurrentPosition(
    (p) => { st.textContent = `Akurasi ±${Math.round(p.coords.accuracy)} m`; pilihTitik(p.coords.latitude, p.coords.longitude, { geser: true }); },
    (e) => { st.textContent = e.code === 1 ? "Izin lokasi ditolak. Pilih titik langsung di peta." : "Lokasi tidak didapat. Pilih titik langsung di peta."; },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
}

// ---------------------------------------------------------------- foto: perkecil ke 1600 px, JPEG, tanpa EXIF
async function perkecil(berkas) {
  if (!/^image\//.test(berkas.type)) throw new Error(`${berkas.name} bukan gambar.`);
  const url = URL.createObjectURL(berkas);
  try {
    const img = await new Promise((ok, gagal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => gagal(new Error(`${berkas.name} tidak bisa dibaca.`)); i.src = url; });
    const s = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.82);
  } finally { URL.revokeObjectURL(url); }
}

async function tambahFoto(daftar) {
  const galat = $("galatForm");
  for (const b of [...daftar]) {
    if (L_.foto.length >= MAKS_FOTO) { tampilGalat(`Maksimal ${MAKS_FOTO} foto.`); break; }
    try { L_.foto.push(await perkecil(b)); galat.hidden = true; } catch (e) { tampilGalat(e.message); }
  }
  gambarFoto();
}

function gambarFoto() {
  $("pratinjauFoto").innerHTML = L_.foto.map((f, i) => `<figure><img src="${f}" alt="Foto laporan ${i + 1}">
    <button type="button" data-hapus="${i}" aria-label="Hapus foto ${i + 1}">×</button></figure>`).join("")
    + (L_.foto.length ? `<p class="bantu">${L_.foto.length}/${MAKS_FOTO} foto</p>` : "");
}

// ---------------------------------------------------------------- kirim
function tampilGalat(pesan) { const g = $("galatForm"); g.textContent = pesan; g.hidden = false; }

function kumpulkan() {
  const jenis = document.querySelector('input[name="jenis"]:checked')?.value;
  const kondisi = document.querySelector('input[name="kondisi"]:checked')?.value;
  if (!L_.titik) return "Pilih lokasi di ruas jalan provinsi pada peta (langkah 1).";
  if (!jenis) return "Pilih apa yang ingin kamu laporkan (langkah 2).";
  if (!kondisi) return "Pilih kondisi jalan saat ini (langkah 3).";
  if (!L_.foto.length) return "Lampirkan minimal satu foto (langkah 5).";
  if (!$("tanggalAmati").value) return "Isi tanggal kamu melihat kondisi ini (langkah 6).";
  if (!$("setuju1").checked || !$("setuju2").checked) return "Centang kedua pernyataan di langkah 7.";
  return {
    lat: L_.titik.lat, lng: L_.titik.lng, jenis, kondisi,
    kerusakan: [...document.querySelectorAll('input[name="rusak"]:checked')].map((c) => c.value),
    ukuran: document.querySelector('input[name="ukuran"]:checked')?.value || null,
    tanggal_amati: $("tanggalAmati").value, keterangan: $("keterangan").value, nama: $("namaPelapor").value, foto: L_.foto,
  };
}

async function kirim(e) {
  e.preventDefault();
  const data = kumpulkan();
  if (typeof data === "string") { tampilGalat(data); return; }
  const tombol = $("btnKirim");
  tombol.disabled = true; tombol.textContent = "Mengirim…";
  try {
    const r = await fetch("/api/laporan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    const hasil = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(hasil.galat || "Laporan gagal dikirim. Coba lagi.");
    $("formLapor").closest(".lapor-tata").hidden = true;
    $("laporSukses").hidden = false;
    $("ketSukses").innerHTML = `Nomor laporan <b>#${hasil.id}</b> di ruas <b>${esc(L_.ruas?.nm_ruas || "")}</b>.
      Laporan sudah tampil di peta dengan status <span class="status-lap menunggu">menunggu verifikasi</span> petugas PU/DBMPR.`;
    $("lihatDiPeta").href = `peta.html?laporan=1&lat=${L_.titik.lat.toFixed(6)}&lng=${L_.titik.lng.toFixed(6)}`;
    window.scrollTo({ top: 0, behavior: "smooth" });
    muatTerbaru();
  } catch (err) {
    tampilGalat(err.message);
  } finally {
    tombol.disabled = false; tombol.textContent = "Kirim laporan";
  }
}

// ---------------------------------------------------------------- laporan terbaru
async function muatTerbaru() {
  try {
    const d = await api("/api/laporan");
    $("laporTerbaru").innerHTML = d.features.length
      ? d.features.slice(0, 6).map(({ properties: p }) => `<li>
          ${p.foto[0] ? `<img src="${p.foto[0]}" alt="" loading="lazy">` : ""}
          <span><b>${NAMA_JENIS[p.jenis] || p.jenis}</b> · ${esc(p.nm_ruas || "")}
          <small>${tglId(p.tanggal_amati)} · <span class="status-lap ${p.status}">${p.status === "terverifikasi" ? "terverifikasi" : "menunggu verifikasi"}</span></small></span></li>`).join("")
      : '<li class="bantu">Belum ada laporan. Jadilah yang pertama!</li>';
  } catch (e) {
    $("laporTerbaru").innerHTML = `<li class="bantu">${esc(e.message)}</li>`;
  }
}

// ---------------------------------------------------------------- mulai
document.addEventListener("DOMContentLoaded", () => {
  $("pilihKondisi").innerHTML = KONDISI.map((k) => `<label><input type="radio" name="kondisi" value="${k.nama}">
    <span><i style="background:${k.warna}"></i><b>${k.nama}</b><small>${k.ciri}</small></span></label>`).join("");
  $("pilihRusak").innerHTML = KERUSAKAN.map(([v, n]) => `<label><input type="checkbox" name="rusak" value="${v}"><span>${n}</span></label>`).join("");
  $("tanggalAmati").value = hariIni();
  $("tanggalAmati").max = hariIni();

  siapkanPeta();
  const q = new URLSearchParams(location.search);
  if (q.get("lat") && q.get("lng")) pilihTitik(Number(q.get("lat")), Number(q.get("lng")), { geser: true });

  $("btnLokasiSaya").addEventListener("click", lokasiSaya);
  for (const id of ["fotoKamera", "fotoGaleri"]) {
    $(id).addEventListener("change", (e) => { tambahFoto(e.target.files); e.target.value = ""; });
  }
  $("pratinjauFoto").addEventListener("click", (e) => {
    const b = e.target.closest("[data-hapus]");
    if (b) { L_.foto.splice(Number(b.dataset.hapus), 1); gambarFoto(); }
  });
  // "sudah diperbaiki" biasanya tanpa kerusakan: bagian kerusakan diredupkan tapi tetap bisa diisi
  document.querySelectorAll('input[name="jenis"]').forEach((r) => r.addEventListener("change", () => {
    $("langkahRusak").classList.toggle("redup", r.value === "sudah_diperbaiki" && r.checked);
  }));
  $("keterangan").addEventListener("input", (e) => { $("hitungKet").textContent = `${e.target.value.length}/500`; });
  $("formLapor").addEventListener("submit", kirim);
  $("btnLaporLagi").addEventListener("click", () => location.assign("lapor.html"));
  muatTerbaru();
});
