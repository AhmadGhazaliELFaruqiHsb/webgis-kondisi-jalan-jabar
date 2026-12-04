"""Unduh catatan PERBAIKAN PERKERASAN jalan dari dokumentasi pemeliharaan DBMPR Jawa Barat
(GeoServer Temanjabar, layer WFS "pemeliharaan"), 2021-2023.

Yang diambil hanya pekerjaan pada permukaan jalan (tambal sulam, pengaspalan, laburan, lapis pondasi),
bukan perawatan bahu jalan, selokan, atau rumput (damija). Hasilnya dipakai untuk menunjukkan apakah
sebuah segmen sudah diperbaiki DBMPR SETELAH survei Roadroid Januari 2021.

Jalankan dari folder proyek:  python data/ambil_perbaikan.py
Hasil: data/perbaikan_dbmpr.csv
"""
import csv
import json
import os
import time
import urllib.parse
import urllib.request

WFS = ("https://geo.temanjabar.net/geoserver/wfs?service=WFS&version=1.0.0&request=GetFeature"
       "&typeName=temanjabar:pemeliharaan&outputFormat=application/json"
       "&propertyName=id,tanggal,ruas_jalan,paket,jenis_pekerjaan,lokasi,lat,long,foto_awal,foto_akhir,is_deleted")
KATA = ["tambal", "aspal", "hotmix", "lapen", "lapis", "overlay", "perkerasan", "patching"]
KELUAR = os.path.join(os.path.dirname(__file__), "perbaikan_dbmpr.csv")


def ambil(tahun, uptd):
    kata = " OR ".join(f"paket ILIKE '%{k}%'" for k in KATA)
    cql = f"tanggal >= '{tahun}-01-01' AND tanggal < '{tahun + 1}-01-01' AND uptd_id = {uptd} AND ({kata})"
    for coba in range(3):
        try:
            with urllib.request.urlopen(WFS + "&CQL_FILTER=" + urllib.parse.quote(cql), timeout=300) as r:
                return [f["properties"] for f in json.load(r)["features"]]
        except Exception as e:  # server kadang lambat
            print("  ulang", tahun, uptd, e)
            time.sleep(5)
    return []


if __name__ == "__main__":
    baris, dilihat = [], set()
    for tahun in (2021, 2022, 2023):
        for uptd in range(1, 7):
            data = ambil(tahun, uptd)
            for p in data:
                if p.get("is_deleted") or not p.get("lat") or not p.get("long") or p["id"] in dilihat:
                    continue
                try:
                    lat, lng = float(p["lat"]), float(p["long"])
                except (TypeError, ValueError):
                    continue
                if not (-8.0 < lat < -5.8 and 106.0 < lng < 109.0):  # di luar Jawa Barat / koordinat salah
                    continue
                dilihat.add(p["id"])
                baris.append({
                    "id": p["id"], "tanggal": str(p["tanggal"])[:10], "ruas_jalan": (p.get("ruas_jalan") or "").strip(),
                    "pekerjaan": (p.get("paket") or p.get("jenis_pekerjaan") or "").strip(),
                    "lokasi": " ".join(str(p.get("lokasi") or "").split()), "lat": round(lat, 6), "lng": round(lng, 6),
                    "foto_awal": p.get("foto_awal") or "", "foto_akhir": p.get("foto_akhir") or "",
                })
            print(tahun, "UPTD", uptd, len(data), "catatan", flush=True)
    with open(KELUAR, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(baris[0].keys()))
        w.writeheader()
        w.writerows(sorted(baris, key=lambda b: (b["tanggal"], b["id"])))
    print(f"perbaikan_dbmpr.csv: {len(baris)} catatan perbaikan perkerasan")
