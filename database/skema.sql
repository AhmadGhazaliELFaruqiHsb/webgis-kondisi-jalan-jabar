-- Tahap 3 - Skema database WebGIS Kondisi Jalan Provinsi Jawa Barat
-- Dijalankan otomatis oleh: npm run impor-db  (aman dijalankan berulang kali)
-- Sistem koordinat seluruh geometri: EPSG:4326 (WGS 84)

CREATE EXTENSION IF NOT EXISTS postgis;

DROP VIEW  IF EXISTS v_kondisi_tahunan;
DROP TABLE IF EXISTS segmen_kondisi;
DROP TABLE IF EXISTS ruas_jalan;
DROP TABLE IF EXISTS batas_jabar;
DROP TABLE IF EXISTS kondisi_kabkota;
DROP TABLE IF EXISTS pembanding_skj;
DROP TABLE IF EXISTS pembanding_visual;
DROP TABLE IF EXISTS pembanding_bps;
DROP TABLE IF EXISTS perbaikan_dbmpr;

-- ---------------------------------------------------------------------------
-- 1. Ruas jalan provinsi (garis) + ringkasan kondisi hasil survei per ruas
-- ---------------------------------------------------------------------------
CREATE TABLE ruas_jalan (
    idruas           varchar(12)  PRIMARY KEY,
    nm_ruas          text         NOT NULL,
    kab_kota         text         NOT NULL,
    wil_uptd         text,
    uptd             varchar(4),
    panjang_km       numeric(8,2),
    iri_rata2        numeric(5,2),
    kondisi          varchar(12)  CHECK (kondisi IN ('Baik','Sedang','Rusak Ringan','Rusak Berat')),
    persen_mantap    numeric(5,1),
    km_baik          numeric(8,2) DEFAULT 0,
    km_sedang        numeric(8,2) DEFAULT 0,
    km_rusak_ringan  numeric(8,2) DEFAULT 0,
    km_rusak_berat   numeric(8,2) DEFAULT 0,
    geom             geometry(MultiLineString, 4326) NOT NULL
);

-- ---------------------------------------------------------------------------
-- 2. Segmen +-1 km dengan nilai IRI (m/km) dan kelas kondisinya
-- ---------------------------------------------------------------------------
CREATE TABLE segmen_kondisi (
    id         serial       PRIMARY KEY,
    idruas     varchar(12)  NOT NULL REFERENCES ruas_jalan (idruas) ON DELETE CASCADE,
    km_awal    numeric(8,2) NOT NULL,
    km_akhir   numeric(8,2) NOT NULL,
    nilai_iri  numeric(5,2) NOT NULL,
    kondisi    varchar(12)  NOT NULL CHECK (kondisi IN ('Baik','Sedang','Rusak Ringan','Rusak Berat')),
    geom       geometry(LineString, 4326) NOT NULL
);

-- ---------------------------------------------------------------------------
-- 3. Batas Provinsi Jawa Barat (poligon)
-- ---------------------------------------------------------------------------
CREATE TABLE batas_jabar (
    id    serial PRIMARY KEY,
    nama  text   NOT NULL,
    geom  geometry(MultiPolygon, 4326) NOT NULL
);

-- ---------------------------------------------------------------------------
-- 4. Panjang jalan per kondisi per Kab/Kota per tahun (Galura Data Jabar)
-- ---------------------------------------------------------------------------
CREATE TABLE kondisi_kabkota (
    id                    integer      PRIMARY KEY,
    kode_kabupaten_kota   varchar(4)   NOT NULL,
    nama_kabupaten_kota   text         NOT NULL,
    wilayah_uptd          text,
    kategori_jalan        varchar(14)  NOT NULL CHECK (kategori_jalan IN ('MANTAP','TIDAK MANTAP')),
    kondisi_jalan         varchar(14)  NOT NULL CHECK (kondisi_jalan IN ('BAIK','SEDANG','RUSAK RINGAN','RUSAK BERAT')),
    panjang_km            numeric(8,2) NOT NULL,
    tahun                 smallint     NOT NULL
);

-- ---------------------------------------------------------------------------
-- 5. Data pembanding untuk validasi (Temanjabar DBMPR, lihat data/ambil_pembanding.py)
--    pembanding_skj    : IRI per segmen menurut segmentasi resmi DBMPR (layer 6_rj_prov_skj)
--    pembanding_visual : luas permukaan per kelas kerusakan, survei visual (layer 1_rj_prov_kemantapan)
-- ---------------------------------------------------------------------------
CREATE TABLE pembanding_skj (
    idsegmen   varchar(20)  PRIMARY KEY,
    idruas     varchar(12)  NOT NULL,
    panjang_m  numeric(10,2) NOT NULL,
    c_iri      numeric(7,4) NOT NULL,
    e_iri      numeric(7,4),
    tanggal    date
);
CREATE TABLE pembanding_visual (
    idruas            varchar(12) PRIMARY KEY,
    kab_kota          text,
    sangat_baik_m2    numeric(12,2) NOT NULL DEFAULT 0,
    baik_m2           numeric(12,2) NOT NULL DEFAULT 0,
    sedang_m2         numeric(12,2) NOT NULL DEFAULT 0,
    jelek_m2          numeric(12,2) NOT NULL DEFAULT 0,
    parah_m2          numeric(12,2) NOT NULL DEFAULT 0,
    sangat_parah_m2   numeric(12,2) NOT NULL DEFAULT 0,
    hancur_m2         numeric(12,2) NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- 6. Statistik resmi BPS: panjang jalan menurut Kab/Kota dan kewenangan, 2019
--    (data/panjang_jalan_bps_2019.csv, jabar.bps.go.id). Angka dibulatkan ke km.
-- ---------------------------------------------------------------------------
CREATE TABLE pembanding_bps (
    kab_kota      text PRIMARY KEY,          -- format sama dengan ruas_jalan.kab_kota
    km_negara     numeric(8,1),
    km_provinsi   numeric(8,1) NOT NULL,
    km_kabkota    numeric(8,1),
    tahun         smallint NOT NULL
);

-- ---------------------------------------------------------------------------
-- 7. Catatan perbaikan perkerasan oleh DBMPR Jawa Barat, 2021-2023 (data/perbaikan_dbmpr.csv,
--    Temanjabar layer pemeliharaan). Setiap titik dicocokkan ke segmen survei terdekat (maks. 100 m)
--    saat impor; titik yang tidak dekat segmen mana pun dibuang.
-- ---------------------------------------------------------------------------
CREATE TABLE perbaikan_dbmpr (
    id          integer PRIMARY KEY,
    tanggal     date NOT NULL,
    ruas_jalan  text,
    pekerjaan   text,
    lokasi      text,
    foto_awal   text,
    foto_akhir  text,
    segmen_id   integer,
    idruas      varchar(12),
    jarak_m     numeric(6,1),
    geom        geometry(Point, 4326) NOT NULL
);

-- ---------------------------------------------------------------------------
-- Indeks: GiST untuk kueri spasial, B-tree untuk filter yang sering dipakai
-- ---------------------------------------------------------------------------
CREATE INDEX idx_ruas_geom        ON ruas_jalan     USING GIST (geom);
CREATE INDEX idx_ruas_kabkota     ON ruas_jalan     (kab_kota);
CREATE INDEX idx_ruas_kondisi     ON ruas_jalan     (kondisi);
CREATE INDEX idx_segmen_geom      ON segmen_kondisi USING GIST (geom);
CREATE INDEX idx_segmen_geog      ON segmen_kondisi USING GIST ((geom::geography));  -- untuk ST_DWithin (meter)
CREATE INDEX idx_segmen_idruas    ON segmen_kondisi (idruas);
CREATE INDEX idx_segmen_kondisi   ON segmen_kondisi (kondisi);
CREATE INDEX idx_batas_geom       ON batas_jabar    USING GIST (geom);
CREATE INDEX idx_kk_nama_tahun    ON kondisi_kabkota (nama_kabupaten_kota, tahun);
CREATE INDEX idx_perbaikan_geom   ON perbaikan_dbmpr USING GIST (geom);
CREATE INDEX idx_perbaikan_segmen ON perbaikan_dbmpr (segmen_id);
CREATE INDEX idx_perbaikan_ruas   ON perbaikan_dbmpr (idruas);

-- ---------------------------------------------------------------------------
-- View: rekap panjang jalan per kondisi per Kab/Kota per tahun
-- "Mantap" menurut Bina Marga = Baik + Sedang
-- ---------------------------------------------------------------------------
CREATE VIEW v_kondisi_tahunan AS
SELECT
    nama_kabupaten_kota                                                    AS kab_kota,
    tahun,
    SUM(panjang_km) FILTER (WHERE kondisi_jalan = 'BAIK')                  AS km_baik,
    SUM(panjang_km) FILTER (WHERE kondisi_jalan = 'SEDANG')                AS km_sedang,
    SUM(panjang_km) FILTER (WHERE kondisi_jalan = 'RUSAK RINGAN')          AS km_rusak_ringan,
    SUM(panjang_km) FILTER (WHERE kondisi_jalan = 'RUSAK BERAT')           AS km_rusak_berat,
    SUM(panjang_km)                                                        AS km_total
FROM kondisi_kabkota
GROUP BY nama_kabupaten_kota, tahun;

-- ---------------------------------------------------------------------------
-- 8. Laporan warga (halaman Lapor). Dibuat dengan IF NOT EXISTS dan TIDAK ikut di-DROP di atas,
--    supaya laporan masyarakat tidak hilang saat npm run impor-db dijalankan ulang.
--    Server juga membuat tabel ini otomatis bila belum ada. Foto disimpan di folder unggahan/laporan.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS laporan_warga (
    id            serial PRIMARY KEY,
    dibuat        timestamptz NOT NULL DEFAULT now(),
    jenis         text NOT NULL,            -- sudah_diperbaiki | sedang_diperbaiki | masih_rusak | kerusakan_baru
    kondisi       text,                     -- Baik | Sedang | Rusak Ringan | Rusak Berat (menurut pelapor)
    kerusakan     text[] NOT NULL DEFAULT '{}',
    ukuran        text,                     -- kecil | sedang | besar
    tanggal_amati date NOT NULL,
    keterangan    text,
    nama          text,                     -- nama atau samaran, opsional
    foto          text[] NOT NULL DEFAULT '{}',
    segmen_id     integer,
    idruas        varchar(12),
    jarak_m       numeric(6,1),
    status        text NOT NULL DEFAULT 'menunggu',   -- menunggu | terverifikasi | ditolak
    geom          geometry(Point, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_laporan_geom ON laporan_warga USING GIST (geom);
