// Tahap 4 - Back end: REST API (Node.js + Express + PostgreSQL/PostGIS)
// Semua endpoint bersifat baca-saja (GET) dan memakai kueri berparameter.
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const compression = require("compression");
const path = require("path");
const { Pool } = require("pg");
const { jalankanValidasi } = require("./database/validasi_data");

const app = express();
const pool = new Pool({ max: 10 }); // PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE dibaca dari .env

// Klasifikasi kondisi berdasarkan IRI (m/km), acuan umum Bina Marga
const KONDISI = [
  { nama: "Baik",         warna: "#2E9E4F", iri_min: 0,  iri_maks: 4 },
  { nama: "Sedang",       warna: "#F2B705", iri_min: 4,  iri_maks: 8 },
  { nama: "Rusak Ringan", warna: "#F08A24", iri_min: 8,  iri_maks: 12 },
  { nama: "Rusak Berat",  warna: "#D63A2F", iri_min: 12, iri_maks: null },
];
const NAMA_KONDISI = KONDISI.map((k) => k.nama);

app.use(cors());
app.use(compression());

// ---------------------------------------------------------------- pembantu
const rute = (fn) => (req, res, next) => fn(req, res, next).catch(next);

class GalatPermintaan extends Error {
  constructor(pesan) { super(pesan); this.status = 400; }
}

// ?kondisi=Baik,Sedang  -> daftar valid. Tanpa parameter = semua kondisi; kosong = tidak ada.
function ambilKondisi(q) {
  if (q === undefined) return NAMA_KONDISI;
  return String(q).split(",").map((s) => s.trim()).filter((s) => NAMA_KONDISI.includes(s));
}
const ambilTeks = (q) => (q === undefined || String(q).trim() === "" ? null : String(q).trim().slice(0, 100));

function ambilAngka(q, nama, { min = -Infinity, maks = Infinity, wajib = false, bawaan = null } = {}) {
  if (q === undefined || q === "") {
    if (wajib) throw new GalatPermintaan(`Parameter "${nama}" wajib diisi.`);
    return bawaan;
  }
  const n = Number(q);
  if (!Number.isFinite(n) || n < min || n > maks) {
    throw new GalatPermintaan(`Parameter "${nama}" harus berupa angka antara ${min} dan ${maks}.`);
  }
  return n;
}

// Membungkus baris hasil kueri (kolom `geom` dalam GeoJSON) menjadi FeatureCollection
function keFeatureCollection(rows, idKolom) {
  return {
    type: "FeatureCollection",
    features: rows.map(({ geom, ...properti }) => ({
      type: "Feature",
      id: idKolom ? properti[idKolom] : undefined,
      geometry: JSON.parse(geom),
      properties: properti,
    })),
  };
}

// Ringkasan per ruas yang dihitung dari SEGMEN 1 km, supaya angka di semua tampilan konsisten dengan peta.
// (Kolom km_* dan persen_mantap di tabel ruas_jalan dihitung per titik survei dan tidak dipakai di tampilan.)
const AGREGAT_SEGMEN = `(
  SELECT idruas,
         SUM(km_akhir - km_awal)::float AS km_survei,
         COALESCE(SUM(km_akhir - km_awal) FILTER (WHERE kondisi = 'Baik'), 0)::float AS km_baik,
         COALESCE(SUM(km_akhir - km_awal) FILTER (WHERE kondisi = 'Sedang'), 0)::float AS km_sedang,
         COALESCE(SUM(km_akhir - km_awal) FILTER (WHERE kondisi = 'Rusak Ringan'), 0)::float AS km_rusak_ringan,
         COALESCE(SUM(km_akhir - km_awal) FILTER (WHERE kondisi = 'Rusak Berat'), 0)::float AS km_rusak_berat,
         ROUND((100 * COALESCE(SUM(km_akhir - km_awal) FILTER (WHERE kondisi IN ('Baik', 'Sedang')), 0)
                / NULLIF(SUM(km_akhir - km_awal), 0))::numeric, 1)::float AS persen_mantap
  FROM segmen_kondisi GROUP BY idruas
)`;

const bulat = (n, d = 2) => Math.round(Number(n) * 10 ** d) / 10 ** d;

// ---------------------------------------------------------------- endpoint
// Cek server dan database
app.get("/api/health", rute(async (req, res) => {
  const r = await pool.query("SELECT PostGIS_Version() AS postgis, NOW() AS waktu");
  res.json({ status: "ok", ...r.rows[0] });
}));

// Metadata untuk membangun filter di front end
app.get("/api/meta", rute(async (req, res) => {
  const [kab, thn] = await Promise.all([
    pool.query(`SELECT kab_kota AS nama, COUNT(*)::int AS jumlah_ruas
                FROM ruas_jalan GROUP BY kab_kota ORDER BY kab_kota`),
    pool.query(`SELECT DISTINCT tahun FROM kondisi_kabkota ORDER BY tahun`),
  ]);
  res.json({ kondisi: KONDISI, kabkota: kab.rows, tahun: thn.rows.map((r) => r.tahun) });
}));

// Batas provinsi (GeoJSON)
app.get("/api/batas", rute(async (req, res) => {
  const r = await pool.query("SELECT nama, ST_AsGeoJSON(geom, 5) AS geom FROM batas_jabar");
  res.json(keFeatureCollection(r.rows));
}));

// Ruas jalan (GeoJSON) - filter: kondisi, kab_kota, q (nama ruas)
app.get("/api/ruas", rute(async (req, res) => {
  const r = await pool.query(
    `SELECT r.idruas, r.nm_ruas, r.kab_kota, r.wil_uptd, r.panjang_km::float AS panjang_km, r.iri_rata2::float AS iri_rata2,
            r.kondisi, a.persen_mantap, ST_AsGeoJSON(r.geom, 6) AS geom
     FROM ruas_jalan r
     LEFT JOIN ${AGREGAT_SEGMEN} a ON a.idruas = r.idruas
     WHERE r.kondisi = ANY($1)
       AND ($2::text IS NULL OR r.kab_kota = $2)
       AND ($3::text IS NULL OR r.nm_ruas ILIKE '%' || $3 || '%')
     ORDER BY r.idruas`,
    [ambilKondisi(req.query.kondisi), ambilTeks(req.query.kab_kota), ambilTeks(req.query.q)]
  );
  res.json(keFeatureCollection(r.rows, "idruas"));
}));
// Segmen kondisi (GeoJSON) - filter: kondisi, kab_kota, idruas
app.get("/api/segmen", rute(async (req, res) => {
  const r = await pool.query(
    `SELECT s.id, s.idruas, r.nm_ruas, r.kab_kota, s.km_awal::float AS km_awal, s.km_akhir::float AS km_akhir,
            s.nilai_iri::float AS nilai_iri, s.kondisi,
            COALESCE(pb.jumlah, 0)::int AS perbaikan_jml, pb.terakhir::text AS perbaikan_terakhir, pb.pekerjaan AS perbaikan_pekerjaan,
            ST_AsGeoJSON(s.geom, 6) AS geom
     FROM segmen_kondisi s
     JOIN ruas_jalan r ON r.idruas = s.idruas
     LEFT JOIN (SELECT segmen_id, COUNT(*) AS jumlah, MAX(tanggal) AS terakhir,
                       (ARRAY_AGG(pekerjaan ORDER BY tanggal DESC))[1] AS pekerjaan
                FROM perbaikan_dbmpr GROUP BY segmen_id) pb ON pb.segmen_id = s.id
     WHERE s.kondisi = ANY($1)
       AND ($2::text IS NULL OR r.kab_kota = $2)
       AND ($3::text IS NULL OR s.idruas = $3)
     ORDER BY s.id`,
    [ambilKondisi(req.query.kondisi), ambilTeks(req.query.kab_kota), ambilTeks(req.query.idruas)]
  );
  res.json(keFeatureCollection(r.rows, "id"));
}));

// Pencarian ruas berdasarkan nama atau kode (untuk kolom cari)
app.get("/api/cari", rute(async (req, res) => {
  const q = ambilTeks(req.query.q);
  if (!q || q.length < 2) return res.json([]);
  const r = await pool.query(
    `SELECT idruas, nm_ruas, kab_kota, kondisi,
            ST_XMin(geom) AS x_min, ST_YMin(geom) AS y_min, ST_XMax(geom) AS x_maks, ST_YMax(geom) AS y_maks
     FROM ruas_jalan
     WHERE nm_ruas ILIKE '%' || $1 || '%' OR idruas ILIKE $1 || '%'
     ORDER BY (nm_ruas ILIKE $1 || '%') DESC, nm_ruas
     LIMIT 8`,
    [q]
  );
  res.json(r.rows);
}));

// Detail satu ruas: atribut, batas peta, geometri, dan seluruh segmennya.
// Panjang per kondisi dan persen mantap dihitung dari segmen (konsisten dengan peta).
app.get("/api/ruas/:id", rute(async (req, res) => {
  const id = ambilTeks(req.params.id);
  const [ruas, segmen, perbaikan] = await Promise.all([
    pool.query(
      `SELECT r.idruas, r.nm_ruas, r.kab_kota, r.wil_uptd, r.uptd, r.panjang_km::float AS panjang_km,
              r.iri_rata2::float AS iri_rata2, r.kondisi,
              a.persen_mantap, a.km_survei, a.km_baik, a.km_sedang, a.km_rusak_ringan, a.km_rusak_berat,
              ST_XMin(r.geom) AS x_min, ST_YMin(r.geom) AS y_min, ST_XMax(r.geom) AS x_maks, ST_YMax(r.geom) AS y_maks,
              ST_AsGeoJSON(r.geom, 6) AS geom
       FROM ruas_jalan r
       LEFT JOIN ${AGREGAT_SEGMEN} a ON a.idruas = r.idruas
       WHERE r.idruas = $1`, [id]),
    pool.query(
      // lat/lng = titik tengah segmen (pasti di badan jalan), dipakai untuk Street View di panel Ruas
      `SELECT km_awal::float AS km_awal, km_akhir::float AS km_akhir, nilai_iri::float AS nilai_iri, kondisi,
              ROUND(ST_Y(ST_LineInterpolatePoint(geom, 0.5))::numeric, 6)::float AS lat,
              ROUND(ST_X(ST_LineInterpolatePoint(geom, 0.5))::numeric, 6)::float AS lng
       FROM segmen_kondisi WHERE idruas = $1 ORDER BY km_awal, id`, [id]),
    pool.query(
      `SELECT p.id, p.tanggal::text AS tanggal, p.pekerjaan, p.lokasi, p.foto_awal, p.foto_akhir,
              s.km_awal::float AS km_awal, s.km_akhir::float AS km_akhir, s.kondisi
       FROM perbaikan_dbmpr p LEFT JOIN segmen_kondisi s ON s.id = p.segmen_id
       WHERE p.idruas = $1 ORDER BY p.tanggal DESC, p.id DESC`, [id]),
  ]);
  if (ruas.rowCount === 0) return res.status(404).json({ galat: `Ruas "${id}" tidak ditemukan.` });
  const { geom, x_min, y_min, x_maks, y_maks, ...atribut } = ruas.rows[0];
  const FOTO = (f) => (f ? "https://tj.temanjabar.net/storage/pekerjaan/" + encodeURIComponent(f) : null);
  res.json({ ...atribut, bbox: [x_min, y_min, x_maks, y_maks], geometri: JSON.parse(geom), segmen: segmen.rows,
    perbaikan: perbaikan.rows.map(({ foto_awal, foto_akhir, ...p }) => ({ ...p, foto_sebelum: FOTO(foto_awal), foto_sesudah: FOTO(foto_akhir) })) });
}));
// Titik perbaikan perkerasan DBMPR 2021-2023 yang menempel pada jalan provinsi (untuk lapisan peta)
app.get("/api/perbaikan", rute(async (req, res) => {
  const r = await pool.query(
    `SELECT p.id, p.tanggal::text AS tanggal, p.pekerjaan, p.lokasi, p.idruas, r.nm_ruas, r.kab_kota,
            s.kondisi AS kondisi_survei, s.nilai_iri::float AS iri_survei, p.foto_awal, p.foto_akhir,
            ST_AsGeoJSON(p.geom, 6) AS geom
     FROM perbaikan_dbmpr p
     JOIN ruas_jalan r ON r.idruas = p.idruas
     LEFT JOIN segmen_kondisi s ON s.id = p.segmen_id
     WHERE ($1::text IS NULL OR r.kab_kota = $1)
     ORDER BY p.tanggal`, [ambilTeks(req.query.kab_kota)]);
  const FOTO = (f) => (f ? "https://tj.temanjabar.net/storage/pekerjaan/" + encodeURIComponent(f) : null);
  res.json(keFeatureCollection(r.rows.map(({ foto_awal, foto_akhir, ...p }) =>
    ({ ...p, foto_sebelum: FOTO(foto_awal), foto_sesudah: FOTO(foto_akhir) })), "id"));
}));

// Peringkat ruas dengan IRI rata-rata tertinggi (terburuk)
app.get("/api/ruas-terparah", rute(async (req, res) => {
  const batas = ambilAngka(req.query.limit, "limit", { min: 1, maks: 50, bawaan: 10 });
  const r = await pool.query(
    `SELECT r.idruas, r.nm_ruas, r.kab_kota, r.iri_rata2::float AS iri_rata2, r.kondisi,
            a.km_rusak_berat, r.panjang_km::float AS panjang_km
     FROM ruas_jalan r
     LEFT JOIN ${AGREGAT_SEGMEN} a ON a.idruas = r.idruas
     WHERE ($1::text IS NULL OR r.kab_kota = $1)
     ORDER BY r.iri_rata2 DESC NULLS LAST, a.km_rusak_berat DESC
     LIMIT $2`,
    [ambilTeks(req.query.kab_kota), batas]
  );
  res.json(r.rows);
}));
// Ringkasan hasil survei (angka utama di panel) - filter: kab_kota
app.get("/api/ringkasan", rute(async (req, res) => {
  const kab = ambilTeks(req.query.kab_kota);
  const [ruas, seg] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS jumlah_ruas, COALESCE(SUM(panjang_km), 0)::float AS panjang_ruas_km
       FROM ruas_jalan WHERE ($1::text IS NULL OR kab_kota = $1)`, [kab]),
    pool.query(
      `SELECT s.kondisi, COUNT(*)::int AS jumlah_segmen, SUM(s.km_akhir - s.km_awal)::float AS km,
              SUM(s.nilai_iri * (s.km_akhir - s.km_awal))::float AS iri_x_km
       FROM segmen_kondisi s JOIN ruas_jalan r ON r.idruas = s.idruas
       WHERE ($1::text IS NULL OR r.kab_kota = $1)
       GROUP BY s.kondisi`, [kab]),
  ]);
  const km = Object.fromEntries(NAMA_KONDISI.map((k) => [k, 0]));
  let jumlahSegmen = 0, iriXkm = 0;
  for (const b of seg.rows) { km[b.kondisi] = bulat(b.km); jumlahSegmen += b.jumlah_segmen; iriXkm += b.iri_x_km; }
  const kmSurvei = Object.values(km).reduce((a, b) => a + b, 0);
  res.json({
    kab_kota: kab,
    jumlah_ruas: ruas.rows[0].jumlah_ruas,
    panjang_ruas_km: bulat(ruas.rows[0].panjang_ruas_km, 1),
    jumlah_segmen: jumlahSegmen,
    km_survei: bulat(kmSurvei, 1),
    km,
    persen_mantap: kmSurvei ? bulat(((km["Baik"] + km["Sedang"]) / kmSurvei) * 100, 1) : null,
    iri_rata2: kmSurvei ? bulat(iriXkm / kmSurvei) : null,
  });
}));

// Pencarian spasial: segmen dalam radius (meter) dari satu titik, diurutkan dari yang terdekat
app.get("/api/terdekat", rute(async (req, res) => {
  const lat = ambilAngka(req.query.lat, "lat", { min: -90, maks: 90, wajib: true });
  const lng = ambilAngka(req.query.lng, "lng", { min: -180, maks: 180, wajib: true });
  const radius = ambilAngka(req.query.radius, "radius", { min: 100, maks: 50000, bawaan: 5000 });
  const batas = ambilAngka(req.query.limit, "limit", { min: 1, maks: 100, bawaan: 30 });
  const kondisi = req.query.kondisi === undefined ? ["Rusak Ringan", "Rusak Berat"] : ambilKondisi(req.query.kondisi);
  const r = await pool.query(
    `WITH titik AS (SELECT ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography AS g)
     SELECT s.id, s.idruas, r.nm_ruas, r.kab_kota, s.km_awal::float AS km_awal, s.km_akhir::float AS km_akhir,
            s.nilai_iri::float AS nilai_iri, s.kondisi,
            ROUND(ST_Distance(s.geom::geography, t.g))::int AS jarak_m,
            ST_AsGeoJSON(s.geom, 6) AS geom
     FROM segmen_kondisi s
     JOIN ruas_jalan r ON r.idruas = s.idruas
     CROSS JOIN titik t
     WHERE ST_DWithin(s.geom::geography, t.g, $3::float8) AND s.kondisi = ANY($4)
     ORDER BY ST_Distance(s.geom::geography, t.g), s.id
     LIMIT $5`,
    [lat, lng, radius, kondisi, batas]
  );
  res.json({ pusat: { lat, lng }, radius_m: radius, ...keFeatureCollection(r.rows, "id") });
}));

// Foto lapangan di sekitar satu titik, dikumpulkan dari beberapa sumber terbuka (tanpa API key):
//  1. Temanjabar, layer WFS "pemeliharaan": foto dokumentasi pemeliharaan DBMPR (sebelum/saat/sesudah), 2021-2023
//  2. Wikimedia Commons: foto bertanda lokasi (geotag) berlisensi bebas, dengan tanggal pengambilan
// Setiap sumber diambil terpisah; bila satu sumber gagal, sumber lain tetap ditampilkan. Berkas foto tidak disalin.
const WFS_TJ = "https://geo.temanjabar.net/geoserver/wfs";
const FOTO_TJ = "https://tj.temanjabar.net/storage/pekerjaan/";
const TAHUN_DATA = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]; // rentang data Galura
const cacheFoto = new Map();
const jarakM = (a, b, c, d) => { // haversine, meter
  const r = Math.PI / 180, x = Math.sin(((c - a) * r) / 2), y = Math.sin(((d - b) * r) / 2);
  return 2 * 6371000 * Math.asin(Math.sqrt(x * x + Math.cos(a * r) * Math.cos(c * r) * y * y));
};
const ambilJSON = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "User-Agent": "SIKOJAB/1.0 (tugas kuliah WebGIS)" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
const bersihHTML = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

async function fotoTemanjabar(lat, lng, radius) {
  const dLat = radius / 111320, dLng = radius / (111320 * Math.cos((lat * Math.PI) / 180));
  const cql = `BBOX(geom,${lng - dLng},${lat - dLat},${lng + dLng},${lat + dLat}) AND foto_awal<>''`;
  const data = await ambilJSON(`${WFS_TJ}?service=WFS&version=1.0.0&request=GetFeature&typeName=temanjabar:pemeliharaan` +
    "&outputFormat=application/json&maxFeatures=500" +
    "&propertyName=id,tanggal,ruas_jalan,jenis_pekerjaan,paket,lokasi,lat,long,foto_awal,foto_sedang,foto_akhir,is_deleted" +
    `&CQL_FILTER=${encodeURIComponent(cql)}`);
  return (data.features || []).map((f) => f.properties)
    .filter((p) => !p.is_deleted && p.lat && p.long && !/wallpaper/i.test(p.foto_awal))
    .map((p) => ({
      sumber: "temanjabar",
      tanggal: String(p.tanggal).slice(0, 10),
      judul: p.ruas_jalan,
      ket: [(p.paket || p.jenis_pekerjaan || "").trim(), String(p.lokasi || "").replace(/\s+/g, " ").trim()].filter(Boolean).join(" · "),
      kredit: "Dokumentasi pemeliharaan DBMPR Jawa Barat (Temanjabar)",
      lat: Number(p.lat), lng: Number(p.long),
      jarak_m: Math.round(jarakM(lat, lng, Number(p.lat), Number(p.long))),
      foto: [["Sebelum", p.foto_awal], ["Saat dikerjakan", p.foto_sedang], ["Sesudah", p.foto_akhir]]
        .filter(([, f]) => f).map(([label, f]) => ({ label, url: FOTO_TJ + encodeURIComponent(f) })),
    }));
}

async function fotoCommons(lat, lng, radius) {
  const q = new URLSearchParams({
    action: "query", format: "json", generator: "geosearch", ggscoord: `${lat}|${lng}`, ggsradius: String(Math.max(radius, 10)),
    ggsnamespace: "6", ggslimit: "50", prop: "imageinfo|coordinates", iiprop: "url|extmetadata", iiurlwidth: "800",
  });
  const data = await ambilJSON(`https://commons.wikimedia.org/w/api.php?${q}`);
  return Object.values(data.query?.pages || {}).map((p) => {
    const ii = p.imageinfo?.[0] || {}, m = ii.extmetadata || {}, c = p.coordinates?.[0];
    const lis = m.LicenseShortName?.value || "";
    if (!/^(CC BY|CC0|Public domain)/i.test(lis) || /NC|ND/.test(lis) || !c || !/\.(jpe?g|png|webp)$/i.test(p.title)) return null;
    const tgl = (m.DateTimeOriginal?.value || m.DateTime?.value || "").match(/\d{4}-\d{2}-\d{2}|\d{4}:\d{2}:\d{2}/);
    return {
      sumber: "commons",
      tanggal: tgl ? tgl[0].replace(/:/g, "-") : "",
      judul: bersihHTML(m.ObjectName?.value) || p.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, ""),
      ket: bersihHTML(m.ImageDescription?.value).slice(0, 160),
      kredit: `${bersihHTML(m.Artist?.value) || "Kontributor"} · ${lis} · Wikimedia Commons`,
      tautan: ii.descriptionurl,
      lat: c.lat, lng: c.lon,
      jarak_m: Math.round(jarakM(lat, lng, c.lat, c.lon)),
      foto: [{ label: "Foto", url: ii.thumburl || ii.url }],
    };
  }).filter((p) => p && p.jarak_m <= radius);
}

app.get("/api/foto", rute(async (req, res) => {
  const lat = ambilAngka(req.query.lat, "lat", { min: -8.5, maks: -5.5, wajib: true });
  const lng = ambilAngka(req.query.lng, "lng", { min: 105.5, maks: 109.5, wajib: true });
  const radius = ambilAngka(req.query.radius, "radius", { min: 50, maks: 1000, bawaan: 300 });
  const kunci = `${lat.toFixed(4)},${lng.toFixed(4)},${radius}`;
  if (!cacheFoto.has(kunci)) {
    const SUMBER = [["temanjabar", "Temanjabar (DBMPR)", fotoTemanjabar], ["commons", "Wikimedia Commons", fotoCommons]];
    const hasil = await Promise.allSettled(SUMBER.map(([, , fn]) => fn(lat, lng, radius)));
    const status = SUMBER.map(([kode, nama], i) => ({ kode, nama, ok: hasil[i].status === "fulfilled",
      jumlah: hasil[i].status === "fulfilled" ? hasil[i].value.length : 0 }));
    const semua = hasil.flatMap((h) => (h.status === "fulfilled" ? h.value : []))
      .sort((a, b) => (b.tanggal || "").localeCompare(a.tanggal || "") || a.jarak_m - b.jarak_m);
    if (cacheFoto.size > 500) cacheFoto.clear();
    // hasil yang semua sumbernya gagal tidak disimpan, supaya bisa dicoba lagi
    if (status.some((s) => s.ok)) cacheFoto.set(kunci, { status, semua });
    else return res.json({ pusat: { lat, lng }, radius_m: radius, sumber: status, per_tahun: [], foto: [] });
  }
  const { status, semua } = cacheFoto.get(kunci);
  res.json({
    pusat: { lat, lng }, radius_m: radius, sumber: status,
    per_tahun: TAHUN_DATA.map((t) => ({ tahun: t, jumlah: semua.filter((p) => p.tanggal.startsWith(String(t))).length })),
    foto: semua.slice(0, 100),
  });
}));

// Tren tahunan (Galura Data Jabar) - provinsi, atau satu Kab/Kota bila ?kab_kota= diisi
app.get("/api/tren", rute(async (req, res) => {
  const r = await pool.query(
    `SELECT tahun,
            SUM(km_baik)::float AS baik, SUM(km_sedang)::float AS sedang,
            SUM(km_rusak_ringan)::float AS rusak_ringan, SUM(km_rusak_berat)::float AS rusak_berat,
            SUM(km_total)::float AS total
     FROM v_kondisi_tahunan
     WHERE ($1::text IS NULL OR kab_kota = $1)
     GROUP BY tahun ORDER BY tahun`,
    [ambilTeks(req.query.kab_kota)]
  );
  res.json(r.rows.map((b) => ({
    tahun: b.tahun,
    km: { "Baik": bulat(b.baik), "Sedang": bulat(b.sedang), "Rusak Ringan": bulat(b.rusak_ringan), "Rusak Berat": bulat(b.rusak_berat) },
    total_km: bulat(b.total),
    persen_mantap: b.total ? bulat(((b.baik + b.sedang) / b.total) * 100, 1) : null,
  })));
}));

// Peringkat Kab/Kota berdasarkan persentase jalan mantap pada satu tahun
app.get("/api/peringkat", rute(async (req, res) => {
  const tahun = ambilAngka(req.query.tahun, "tahun", { min: 2000, maks: 2100, bawaan: null });
  const r = await pool.query(
    `SELECT kab_kota, tahun, km_total::float AS total_km, km_rusak_berat::float AS km_rusak_berat,
            km_rusak_ringan::float AS km_rusak_ringan, km_baik::float AS km_baik, km_sedang::float AS km_sedang,
            ROUND(((km_baik + km_sedang) / NULLIF(km_total, 0) * 100)::numeric, 1)::float AS persen_mantap
     FROM v_kondisi_tahunan
     WHERE tahun = COALESCE($1::int, (SELECT MAX(tahun) FROM kondisi_kabkota))
     ORDER BY persen_mantap DESC NULLS LAST, kab_kota`,
    [tahun]
  );
  res.json(r.rows);
}));

// Panjang jalan menurut kewenangan (nasional / provinsi / kab-kota) per Kab/Kota, BPS 2019
app.get("/api/kewenangan", rute(async (req, res) => {
  const r = await pool.query(
    `SELECT kab_kota, km_negara::float AS nasional, km_provinsi::float AS provinsi, km_kabkota::float AS kabkota, tahun
     FROM pembanding_bps ORDER BY (km_negara + km_provinsi + km_kabkota) DESC`);
  res.json(r.rows);
}));

// Validasi keakuratan data (hasil di-cache 10 menit karena kuerinya cukup berat)
let cacheValidasi = null;
app.get("/api/validasi", rute(async (req, res) => {
  if (!cacheValidasi || Date.now() - cacheValidasi.waktu > 10 * 60 * 1000) {
    cacheValidasi = { waktu: Date.now(), isi: await jalankanValidasi(pool) };
  }
  res.json(cacheValidasi.isi);
}));

// ---------------------------------------------------------------- laporan warga
// Warga melaporkan kondisi terbaru sebuah titik jalan provinsi (sudah diperbaiki / masih rusak / kerusakan baru),
// lengkap dengan 1-3 foto. Foto dikirim sebagai data URL (sudah diperkecil di browser), disimpan di folder
// unggahan/laporan. Semua laporan berstatus "menunggu" sampai diverifikasi petugas PU/DBMPR.
// Tabel laporan_warga TIDAK ikut dihapus saat npm run impor-db, supaya laporan tidak hilang.
const fs = require("fs");
const DIR_UNGGAHAN = path.join(__dirname, "unggahan", "laporan");
const JENIS_LAPORAN = ["sudah_diperbaiki", "sedang_diperbaiki", "masih_rusak", "kerusakan_baru"];
const JENIS_KERUSAKAN = ["lubang", "retak", "bergelombang", "amblas", "aspal_terkelupas", "genangan", "longsor", "lainnya"];
const UKURAN = ["kecil", "sedang", "besar"];
const SKEMA_LAPORAN = `
  CREATE TABLE IF NOT EXISTS laporan_warga (
    id            serial PRIMARY KEY,
    dibuat        timestamptz NOT NULL DEFAULT now(),
    jenis         text NOT NULL,
    kondisi       text,
    kerusakan     text[] NOT NULL DEFAULT '{}',
    ukuran        text,
    tanggal_amati date NOT NULL,
    keterangan    text,
    nama          text,
    foto          text[] NOT NULL DEFAULT '{}',
    segmen_id     integer,
    idruas        varchar(12),
    jarak_m       numeric(6,1),
    status        text NOT NULL DEFAULT 'menunggu',
    geom          geometry(Point, 4326) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_laporan_geom ON laporan_warga USING GIST (geom);`;
let skemaLaporanSiap = null;
const pastikanTabelLaporan = () => (skemaLaporanSiap ||= pool.query(SKEMA_LAPORAN).catch((e) => { skemaLaporanSiap = null; throw e; }));

// batas sederhana agar tidak dibanjiri kiriman: 5 laporan per 10 menit per alamat IP
const riwayatKirim = new Map();
function cekBatasKirim(ip) {
  const kini = Date.now(), daftar = (riwayatKirim.get(ip) || []).filter((t) => kini - t < 10 * 60 * 1000);
  if (daftar.length >= 5) throw new GalatPermintaan("Terlalu banyak laporan dalam waktu singkat. Coba lagi beberapa menit lagi.");
  daftar.push(kini); riwayatKirim.set(ip, daftar);
}
const teksBersih = (s, maks) => String(s || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, maks);
const urlFoto = (berkas) => `/unggahan/laporan/${berkas}`;

app.post("/api/laporan", express.json({ limit: "12mb" }), rute(async (req, res) => {
  cekBatasKirim(req.ip);
  await pastikanTabelLaporan();
  const b = req.body || {};
  const lat = ambilAngka(b.lat, "lat", { min: -8.0, maks: -5.8, wajib: true });
  const lng = ambilAngka(b.lng, "lng", { min: 106.0, maks: 109.0, wajib: true });
  if (!JENIS_LAPORAN.includes(b.jenis)) throw new GalatPermintaan("Pilih jenis laporan.");
  const kondisi = b.kondisi ? String(b.kondisi) : null;
  if (kondisi && !NAMA_KONDISI.includes(kondisi)) throw new GalatPermintaan("Kondisi jalan tidak dikenal.");
  const kerusakan = [...new Set((Array.isArray(b.kerusakan) ? b.kerusakan : []).map(String))].filter((k) => JENIS_KERUSAKAN.includes(k));
  const ukuran = UKURAN.includes(b.ukuran) ? b.ukuran : null;
  const tgl = String(b.tanggal_amati || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl) || tgl < "2020-01-01" || new Date(tgl) > new Date(Date.now() + 864e5)) {
    throw new GalatPermintaan("Tanggal pengamatan tidak valid.");
  }
  const foto = Array.isArray(b.foto) ? b.foto.slice(0, 3) : [];
  if (!foto.length) throw new GalatPermintaan("Lampirkan minimal satu foto kondisi jalan.");
  const berkasFoto = foto.map((f, i) => {
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(f));
    if (!m) throw new GalatPermintaan(`Foto ke-${i + 1} harus berupa gambar JPG, PNG, atau WEBP.`);
    const isi = Buffer.from(m[2], "base64");
    if (isi.length > 3 * 1024 * 1024) throw new GalatPermintaan(`Foto ke-${i + 1} terlalu besar (maks. 3 MB).`);
    return { isi, ext: m[1] === "jpeg" ? "jpg" : m[1] };
  });

  // cocokkan ke segmen jalan provinsi terdekat (maks. 300 m)
  const seg = (await pool.query(
    `SELECT s.id, s.idruas, ST_Distance(s.geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography)::float AS jarak
     FROM segmen_kondisi s ORDER BY s.geom <-> ST_SetSRID(ST_MakePoint($1, $2), 4326) LIMIT 1`, [lng, lat])).rows[0];
  if (!seg || seg.jarak > 300) {
    throw new GalatPermintaan("Titik yang dipilih terlalu jauh dari jalan provinsi (lebih dari 300 m). Geser titik ke ruas jalan provinsi terdekat.");
  }

  const r = await pool.query(
    `INSERT INTO laporan_warga (jenis, kondisi, kerusakan, ukuran, tanggal_amati, keterangan, nama, segmen_id, idruas, jarak_m, geom)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, ST_SetSRID(ST_MakePoint($11, $12), 4326)) RETURNING id`,
    [b.jenis, kondisi, kerusakan, ukuran, tgl, teksBersih(b.keterangan, 500) || null, teksBersih(b.nama, 60) || null,
     seg.id, seg.idruas, Math.round(seg.jarak * 10) / 10, lng, lat]);
  const id = r.rows[0].id;
  fs.mkdirSync(DIR_UNGGAHAN, { recursive: true });
  const nama = berkasFoto.map((f, i) => { const n = `${id}-${i + 1}.${f.ext}`; fs.writeFileSync(path.join(DIR_UNGGAHAN, n), f.isi); return n; });
  await pool.query("UPDATE laporan_warga SET foto = $2 WHERE id = $1", [id, nama]);
  res.status(201).json({ id, status: "menunggu", idruas: seg.idruas, jarak_m: Math.round(seg.jarak) });
}));

// Daftar laporan warga (GeoJSON) untuk lapisan peta; laporan yang ditolak petugas tidak ditampilkan
app.get("/api/laporan", rute(async (req, res) => {
  await pastikanTabelLaporan();
  const r = await pool.query(
    `SELECT l.id, l.dibuat, l.jenis, l.kondisi, l.kerusakan, l.ukuran, l.tanggal_amati::text AS tanggal_amati,
            l.keterangan, l.nama, l.foto, l.status, l.idruas, r.nm_ruas, r.kab_kota,
            s.kondisi AS kondisi_survei, s.km_awal::float AS km_awal, s.km_akhir::float AS km_akhir,
            ST_AsGeoJSON(l.geom, 6) AS geom
     FROM laporan_warga l
     LEFT JOIN ruas_jalan r ON r.idruas = l.idruas
     LEFT JOIN segmen_kondisi s ON s.id = l.segmen_id
     WHERE l.status <> 'ditolak' AND ($1::text IS NULL OR l.idruas = $1)
     ORDER BY l.dibuat DESC LIMIT 500`, [ambilTeks(req.query.idruas)]);
  res.json(keFeatureCollection(r.rows.map((x) => ({ ...x, foto: x.foto.map(urlFoto) })), "id"));
}));

// Ruas dan kondisi survei terdekat dari sebuah titik (untuk formulir laporan)
app.get("/api/titik-ruas", rute(async (req, res) => {
  const lat = ambilAngka(req.query.lat, "lat", { min: -90, maks: 90, wajib: true });
  const lng = ambilAngka(req.query.lng, "lng", { min: -180, maks: 180, wajib: true });
  const r = (await pool.query(
    `SELECT s.idruas, r.nm_ruas, r.kab_kota, s.kondisi, s.nilai_iri::float AS nilai_iri, s.km_awal::float AS km_awal, s.km_akhir::float AS km_akhir,
            ROUND(ST_Distance(s.geom::geography, t.g))::int AS jarak_m,
            ST_Y(ST_ClosestPoint(s.geom, t.p)) AS lat_jalan, ST_X(ST_ClosestPoint(s.geom, t.p)) AS lng_jalan,
            (SELECT MAX(tanggal)::text FROM perbaikan_dbmpr p WHERE p.segmen_id = s.id) AS perbaikan_terakhir
     FROM (SELECT ST_SetSRID(ST_MakePoint($2, $1), 4326) AS p, ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography AS g) t
     CROSS JOIN LATERAL (SELECT * FROM segmen_kondisi ORDER BY geom <-> t.p LIMIT 1) s
     JOIN ruas_jalan r ON r.idruas = s.idruas`, [lat, lng])).rows[0];
  res.json(r || null);
}));

app.use("/unggahan", express.static(path.join(__dirname, "unggahan"), { maxAge: "1d" }));

// ---------------------------------------------------------------- berkas statis
app.use(express.static(path.join(__dirname, "public"), {
  extensions: ["html"], // /peta, /dashboard, dst. membuka peta.html, dashboard.html
  setHeaders: (res, berkas) => {
    // pustaka vendor jarang berubah; kode aplikasi selalu dicek ulang agar perubahan langsung terlihat
    res.setHeader("Cache-Control", berkas.includes(`${path.sep}vendor${path.sep}`) ? "public, max-age=86400" : "no-cache");
  },
}));

app.use("/api", (req, res) => res.status(404).json({ galat: "Endpoint tidak ditemukan." }));

// Penanganan galat (kesalahan input = 400, database mati = 503, lainnya = 500)
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.status === 400) return res.status(400).json({ galat: err.message });
  const dbMati = ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "28P01", "3D000", "57P03"].includes(err.code);
  if (dbMati) {
    return res.status(503).json({
      galat: "Database tidak dapat diakses. Pastikan PostgreSQL berjalan, PGPASSWORD di .env benar, dan data sudah diimpor (npm run impor-db).",
    });
  }
  if (err.code === "42P01") {
    return res.status(503).json({ galat: "Tabel belum ada. Jalankan: npm run impor-db" });
  }
  console.error("[X]", err);
  res.status(500).json({ galat: "Terjadi kesalahan pada server." });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`[OK] Server berjalan di http://localhost:${PORT}`);
  try {
    const r = await pool.query("SELECT COUNT(*)::int AS n FROM segmen_kondisi");
    console.log(`[OK] Database terhubung (${r.rows[0].n} segmen jalan)`);
  } catch (err) {
    console.warn(`[!] Database belum siap: ${err.message}`);
    console.warn("    Jalankan: npm run cek-db, lalu npm run impor-db");
  }
});
