"use strict";
// Modul peta: Leaflet, lapisan, penyorotan, legenda, dan pencarian titik.

const Peta = (() => {
  let map, tilesAktif, labelAktif, ctrlLegenda;
  let warnaPilih = "#00E5FF";
  let ref = { lingkaran: null, akurasi: null, titik: null, halo: [] };
  let lapBatas = null;
  const grupSegmen = L.layerGroup();
  const grupRuas = L.layerGroup();
  const grupSorot = L.layerGroup();
  const grupHasil = L.layerGroup();
  const grupLokasi = L.layerGroup();
  // titik perbaikan perkerasan DBMPR 2021-2023 (dimuat saat lapisan pertama kali dinyalakan)
  const grupPerbaikan = L.layerGroup();
  let perbaikanDimuat = false;
  // laporan warga (dimuat saat lapisan dinyalakan; dimuat ulang setiap kali dinyalakan agar laporan baru ikut tampil)
  const grupLaporan = L.layerGroup();
  const hasilPerId = new Map();
  let tokenSegmen = 0, tokenRuas = 0;
  let rSegmen = null;
  let aksiKlikTitik = null;
  let kembali = { pilihRuas() {}, detail() {} };
  const visibel = { segmen: true, ruas: false, batas: true, perbaikan: false, laporan: false };

  const tebal = (z) => (z <= 7 ? 1.8 : z <= 8 ? 2.2 : z <= 9 ? 2.8 : z <= 10 ? 3.4 : z <= 11 ? 4.2 : z <= 12 ? 5 : 6.5);
  const tebalSekarang = () => tebal(map.getZoom());

  const gayaSegmen = (f) => ({ color: INFO[f.properties.kondisi].warna, weight: tebalSekarang(), opacity: 1, lineCap: "round", lineJoin: "round" });
  const gayaBayang = () => ({ color: warnaTema("bayang-jalan"), weight: tebalSekarang() + 2.6, opacity: 0.7, lineCap: "round", lineJoin: "round" });
  const gayaRuas = (f) => ({ color: INFO[f.properties.kondisi].warna, weight: Math.max(1.5, tebalSekarang() - 1), opacity: 0.9, lineCap: "round" });
  const gayaSorot = () => ({ color: warnaTema("aksen"), weight: tebalSekarang() + 6, opacity: 0.95, lineCap: "round", lineJoin: "round" });

  // arah segmen (titik awal ke titik akhir garis), agar kamera Street View menghadap sepanjang jalan
  const arahSegmen = (g) => {
    const c = g && g.type === "LineString" ? g.coordinates : null;
    return c && c.length > 1 ? arahKe({ lat: c[0][1], lng: c[0][0] }, { lat: c[c.length - 1][1], lng: c[c.length - 1][0] }) : 0;
  };

  // Pop-up segmen: Street View asli di titik yang diklik (ilustrasi hanya dipakai bila titik tidak diketahui)
  const tglPerbaikan = (s) => (s ? new Date(s + "T00:00:00").toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }) : "");
  function isiPopup(p, latlng, arah = 0) {
    const k = INFO[p.kondisi];
    const sv = latlng
      ? `<a class="tombol" href="${urlStreetView(latlng.lat, latlng.lng)}" target="_blank" rel="noopener noreferrer" title="Buka Street View di tab baru">Layar penuh</a>
         <a class="tombol" href="${urlGoogleMaps(latlng.lat, latlng.lng)}" target="_blank" rel="noopener noreferrer" title="Buka lokasi ini di Google Maps (tab baru)">Google Maps ↗</a>`
      : "";
    const foto = latlng
      ? `<div class="pop-sv"><iframe src="${urlStreetViewSemat(latlng.lat, latlng.lng, arah)}" title="Google Street View ${esc(p.nm_ruas)}"
           referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe></div>
         <div class="pop-cap">Google Street View, tanggal foto berbeda dengan survei 2021</div>`
      : `<img class="pop-foto" src="${k.gambar}" alt="Ilustrasi jalan kondisi ${k.nama.toLowerCase()}">
         <div class="pop-cap">Ilustrasi umum kondisi ${k.nama.toLowerCase()}, bukan foto ruas ini</div>`;
    return `${foto}
      <div class="pop-nama">${esc(p.nm_ruas)}</div>
      <div class="pop-kab">${esc(judul(p.kab_kota))}</div>
      <div class="pop-baris"><span>Segmen</span><span>Km ${fmt(p.km_awal, 1)} - ${fmt(p.km_akhir, 1)}</span></div>
      <div class="pop-baris"><span>Nilai IRI</span><span>${fmt(p.nilai_iri, 2)} m/km</span></div>
      <div class="pop-baris"><span>Kondisi</span><span class="chip" style="background:${k.warna};color:${k.teks}">${k.nama}</span></div>
      ${p.perbaikan_jml === undefined ? "" : p.perbaikan_jml > 0
        ? `<div class="pop-perbaikan sudah"><b>Sudah diperbaiki DBMPR</b> ${tglPerbaikan(p.perbaikan_terakhir)}${p.perbaikan_jml > 1 ? ` (${p.perbaikan_jml} kali sejak 2021)` : ""}<br><small>${esc(p.perbaikan_pekerjaan || "")}. Kondisi survei Jan 2021 mungkin sudah berubah.</small></div>`
        : `<div class="pop-perbaikan"><b>Belum ada catatan perbaikan DBMPR</b> (2021–2023) di segmen ini.</div>`}
      <div class="pop-aksi"><button type="button" class="tombol" data-aksi="detail" data-id="${esc(p.idruas)}">Lihat detail ruas</button>${latlng
        ? `<button type="button" class="tombol tombol-isi" data-aksi="foto" data-lat="${latlng.lat}" data-lng="${latlng.lng}" data-nama="${esc(p.nm_ruas)}"
             title="Foto lapangan di sekitar titik ini, per tahun">Foto per tahun</button>
           <a class="tombol" href="lapor.html?lat=${latlng.lat.toFixed(6)}&lng=${latlng.lng.toFixed(6)}" title="Laporkan kondisi terbaru titik ini">Lapor kondisi terbaru</a>` : ""}${sv}</div>`;
  }

  function kaitkan(feature, layer, aksiKlik) {
    const p = feature.properties;
    layer.bindTooltip(`<strong>${esc(p.nm_ruas)}</strong><br>${p.kondisi}, IRI ${fmt(p.nilai_iri ?? p.iri_rata2, 2)}`, { sticky: true, className: "tip", opacity: 1 });
    layer.on("mouseover", () => layer.setStyle({ weight: layer.options.weight + 2 }));
    layer.on("mouseout", () => layer.setStyle({ weight: layer.options.weight - 2 }));
    layer.on("click", (e) => {
      if (aksiKlikTitik) return; // mode "pilih titik": biarkan klik diteruskan ke peta
      L.DomEvent.stopPropagation(e);
      aksiKlik(e, p);
    });
  }

  function init(opsi) {
    kembali = opsi;
    map = L.map("peta", { zoomControl: false, preferCanvas: true, minZoom: 6, maxZoom: 18, center: [-6.9, 107.6], zoom: 8 });
    FotoLokasi.pasang(map);
    // tata letak ala Google Maps: zoom dan "lokasi saya" di kanan bawah, pilihan lapisan di kiri bawah
    L.control.zoom({ position: "bottomright" }).addTo(map);
    const ctrlLokasi = L.control({ position: "bottomright" });
    ctrlLokasi.onAdd = () => {
      const b = L.DomUtil.create("button", "tombol-peta");
      b.type = "button"; b.title = "Lokasi saya"; b.setAttribute("aria-label", "Tampilkan jalan rusak di sekitar lokasi saya");
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/></svg>';
      L.DomEvent.disableClickPropagation(b);
      b.addEventListener("click", () => kembali.lokasi && kembali.lokasi());
      return b;
    };
    ctrlLokasi.addTo(map);

    // Panel "Lapisan peta" (pola tata letak seperti aplikasi peta umumnya; gambar pratinjau diambil dari ubin
    // peta dasar milik aplikasi ini sendiri, ikon digambar sendiri; tidak memakai aset atau ubin Google)
    // gelap/terang tidak ditampilkan sebagai pilihan: "Standar" otomatis memakai salah satunya sesuai tema
    const pratinjau = (k) => PETA_DASAR[k === "standar" ? "jalan" : k].url.replace("{z}", 10).replace("{x}", 818).replace("{y}", 531); // Bandung
    const ikonDetail = {
      lapSegmen: '<svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><path d="M4 26 L16 18 L28 20 L44 6" stroke="#2E9E4F" stroke-width="4" fill="none"/><path d="M16 18 L28 20" stroke="#F2B705" stroke-width="4"/><path d="M28 20 L36 13" stroke="#F08A24" stroke-width="4"/><path d="M36 13 L44 6" stroke="#D63A2F" stroke-width="4"/></svg>',
      lapRuas: '<svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><path d="M4 8 C14 10 18 24 28 22 S40 10 44 12" stroke="#F08A24" stroke-width="5" fill="none" stroke-linecap="round"/></svg>',
      lapPerbaikan: '<svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><path d="M4 24 C16 20 24 10 44 8" stroke="#9AA4AF" stroke-width="3" fill="none"/><circle cx="14" cy="21" r="4" fill="#1E88E5" stroke="#fff" stroke-width="1.5"/><circle cx="28" cy="14" r="4" fill="#1E88E5" stroke="#fff" stroke-width="1.5"/><circle cx="40" cy="9" r="4" fill="#1E88E5" stroke="#fff" stroke-width="1.5"/></svg>',
      lapLaporan: '<svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><path d="M4 24 C16 20 24 10 44 8" stroke="#9AA4AF" stroke-width="3" fill="none"/><path d="M24 4 a6 6 0 0 1 6 6 c0 5-6 11-6 11 s-6-6-6-11 a6 6 0 0 1 6-6z" fill="#8E44AD" stroke="#fff" stroke-width="1.5"/><circle cx="24" cy="10" r="2.2" fill="#fff"/></svg>',
      lapBatas: '<svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><path d="M6 6 L30 4 L42 14 L38 28 L12 26 Z" stroke="#5F6B78" stroke-width="2" stroke-dasharray="4 3" fill="none"/></svg>',
    };
    const NAMA_DETAIL = { lapSegmen: "Segmen kondisi", lapRuas: "Ruas rata-rata", lapPerbaikan: "Perbaikan DBMPR", lapLaporan: "Laporan warga", lapBatas: "Batas provinsi" };
    const ctrlLapisan = L.control({ position: "bottomleft" });
    ctrlLapisan.onAdd = () => {
      const d = L.DomUtil.create("div", "kontrol-lapisan");
      d.innerHTML = `<button type="button" class="tombol-lapisan" aria-expanded="false" aria-controls="menuLapisan" title="Lapisan peta">
          <img src="${pratinjau("satelit")}" alt=""><span>Lapisan</span></button>
        <div class="panel-lapisan" id="menuLapisan" role="dialog" aria-label="Lapisan peta" hidden>
          <div class="pl-kepala"><strong>Lapisan peta</strong>
            <button type="button" class="pl-tutup" aria-label="Tutup">×</button></div>
          <p class="pl-judul">Jenis peta</p>
          <div class="pl-grid">${JENIS_PETA.map((k) => `<button type="button" class="pl-ubin" data-k="${k}" aria-pressed="false">
              <img src="${pratinjau(k)}" alt="" loading="lazy" class="${k === "standar" ? "dasar-redup" : ""}"><span>${namaJenisPeta(k)}</span></button>`).join("")}</div>
          <p class="pl-judul">Detail peta</p>
          <div class="pl-grid">${Object.keys(ikonDetail).map((id) => `<button type="button" class="pl-ubin" data-lap="${id}" aria-pressed="false">
              ${ikonDetail[id]}<span>${NAMA_DETAIL[id]}</span></button>`).join("")}</div>
          <p class="pl-judul">Alat peta</p>
          <div class="pl-grid">
            <button type="button" class="pl-ubin" data-alat="titik"><svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><circle cx="24" cy="16" r="11" fill="rgba(45,59,255,.12)" stroke="#2D3BFF" stroke-width="1.5"/><circle cx="24" cy="16" r="3" fill="#2D3BFF"/></svg><span>Jalan rusak di sekitar titik</span></button>
            <button type="button" class="pl-ubin" data-alat="lokasi"><svg viewBox="0 0 48 32"><rect width="48" height="32" fill="#eef1f4"/><circle cx="24" cy="16" r="5" fill="#2D3BFF" stroke="#fff" stroke-width="2"/><circle cx="24" cy="16" r="10" fill="none" stroke="#2D3BFF" stroke-opacity=".35" stroke-width="3"/></svg><span>Lokasi saya</span></button>
          </div>
        </div>`;
      L.DomEvent.disableClickPropagation(d);
      L.DomEvent.disableScrollPropagation(d);
      const tombol = d.querySelector(".tombol-lapisan"), menu = d.querySelector(".panel-lapisan");
      const segarDetail = () => {
        for (const b of menu.querySelectorAll("[data-lap]")) {
          const c = document.getElementById(b.dataset.lap);
          b.setAttribute("aria-pressed", String(!!(c && c.checked)));
        }
      };
      const buka = (b) => { menu.hidden = !b; tombol.setAttribute("aria-expanded", String(b)); if (b) segarDetail(); };
      tombol.addEventListener("click", () => buka(menu.hidden));
      menu.querySelector(".pl-tutup").addEventListener("click", () => buka(false));
      menu.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.k) kembali.pilihDasar && kembali.pilihDasar(b.dataset.k);
        if (b.dataset.lap) { // menyalakan/mematikan lapisan lewat kotak centang yang sama di panel samping
          const c = document.getElementById(b.dataset.lap);
          if (c) { c.checked = !c.checked; c.dispatchEvent(new Event("change", { bubbles: true })); segarDetail(); }
        }
        if (b.dataset.alat) {
          buka(false);
          if (b.dataset.alat === "lokasi") kembali.lokasi && kembali.lokasi();
          else document.getElementById("btnTitik")?.click();
        }
      });
      document.addEventListener("change", (e) => { if (e.target.id in ikonDetail) segarDetail(); });
      document.addEventListener("click", (e) => { if (!d.contains(e.target)) buka(false); });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) buka(false); });
      return d;
    };
    ctrlLapisan.addTo(map);
    L.control.scale({ metric: true, imperial: false, position: "bottomleft" }).addTo(map);

    // urutan tumpukan: batas < ruas < bayangan < sorotan < segmen < hasil pencarian titik
    [["batas", 350], ["ruas", 380], ["bayang", 400], ["sorot", 405], ["segmen", 410], ["hasil", 420]].forEach(([n, z]) => {
      map.createPane(n).style.zIndex = z;
    });

    rSegmen = L.canvas({ pane: "segmen", padding: 0.4, tolerance: 6 });
    ubahDasar(JENIS_BAWAAN === "standar" ? dasarAwal() : JENIS_BAWAAN);
    grupSorot.addTo(map);
    grupHasil.addTo(map);
    grupLokasi.addTo(map);
    grupSegmen.addTo(map);

    // legenda
    ctrlLegenda = L.control({ position: "topright" });
    ctrlLegenda.onAdd = () => {
      const d = L.DomUtil.create("div", "legenda");
      d.innerHTML = `<h4 role="button" tabindex="0" aria-expanded="true" title="Klik untuk menyembunyikan atau menampilkan">Kondisi jalan</h4><ul>${KONDISI.map((k) =>
        `<li><i style="background:${k.warna}"></i>${k.nama}<span>${k.rentang.replace("IRI ", "")}</span></li>`).join("")}</ul>
        <p>Hanya jalan provinsi (297 ruas) yang diberi warna. IRI dalam m/km, survei Roadroid Jan 2021</p>
        <p class="leg-perbaikan" hidden><i></i>Titik perbaikan perkerasan DBMPR 2021–2023</p>
        <p class="leg-laporan" hidden><i></i>Laporan warga (menunggu verifikasi PU)</p>`;
      L.DomEvent.disableClickPropagation(d);
      const judulLegenda = d.querySelector("h4");
      const alih = (tutup) => { d.classList.toggle("tutup", tutup); judulLegenda.setAttribute("aria-expanded", String(!tutup)); };
      judulLegenda.addEventListener("click", () => alih(!d.classList.contains("tutup")));
      judulLegenda.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); alih(!d.classList.contains("tutup")); } });
      if (window.matchMedia("(max-width: 860px)").matches) alih(true); // di ponsel, legenda mulai terlipat
      return d;
    };
    ctrlLegenda.addTo(map);

    // koordinat kursor
    const koor = L.control({ position: "bottomleft" });
    koor.onAdd = () => { const d = L.DomUtil.create("div", "koordinat"); d.id = "koordinat"; d.textContent = "Arahkan kursor ke peta"; return d; };
    koor.addTo(map);
    map.on("mousemove", (e) => {
      const d = document.getElementById("koordinat");
      if (d) d.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}  zoom ${map.getZoom()}`;
    });

    // klik peta: dipakai alat "titik di peta"
    map.on("click", (e) => {
      if (aksiKlikTitik) { const f = aksiKlikTitik; aksiKlikTitik = null; map.getContainer().classList.remove("mode-titik"); f(e.latlng); }
    });

    // tombol "Lihat detail ruas" di pop-up
    map.on("popupopen", (e) => {
      map.eachLayer((l) => l.closeTooltip && l.closeTooltip()); // tooltip hover tidak menimpa pop-up
      const tombol = e.popup.getElement()?.querySelector('[data-aksi="detail"]');
      if (tombol) tombol.addEventListener("click", () => { kembali.detail(tombol.dataset.id); map.closePopup(); });
      const tFoto = e.popup.getElement()?.querySelector('[data-aksi="foto"]');
      if (tFoto) tFoto.addEventListener("click", () =>
        FotoLokasi.buka(Number(tFoto.dataset.lat), Number(tFoto.dataset.lng), tFoto.dataset.nama));
    });

    map.on("zoomend", segarkanGaya);
    return map;
  }

  // gambar ulang gaya garis (dipakai saat zoom berubah dan saat tema berganti)
  function segarkanGaya() {
    grupSegmen.eachLayer((g) => g.setStyle && g.eachLayer && g.setStyle(g.options.style));
    grupRuas.eachLayer((g) => g.setStyle && g.setStyle(g.options.style));
    grupSorot.eachLayer((g) => g.setStyle && g.setStyle(gayaSorot));
    grupHasil.eachLayer((g) => g.options && g.options.dinamis && g.setStyle(g.options.style));
    ref.halo.forEach((h) => h.setStyle(h.options.style));
  }

  function ubahDasar(kunci) {
    const d = PETA_DASAR[kunci];
    warnaPilih = d.pilih;
    document.documentElement.style.setProperty("--pilih", warnaPilih);
    document.documentElement.style.setProperty("--pilih-teks", d.teksPilih);
    terapkanWarnaPilih();
    if (tilesAktif) map.removeLayer(tilesAktif);
    if (labelAktif) { map.removeLayer(labelAktif); labelAktif = null; }
    tilesAktif = L.tileLayer(d.url, d.opsi).addTo(map);
    tilesAktif.bringToBack();
    if (d.label) labelAktif = L.tileLayer(d.label, d.opsi).addTo(map); // tulisan di atas peta dasar, di bawah garis jalan
    const menu = document.getElementById("menuLapisan");
    if (menu) for (const b of menu.querySelectorAll("[data-k]")) b.setAttribute("aria-pressed", String(b.dataset.k === jenisDariDasar(kunci)));
  }

  // Ruang peta yang tertutup panel melayang (desktop), agar zoom ke ruas tidak jatuh di belakang panel
  function ruangPanel() {
    const sisi = document.getElementById("sisi");
    const melayang = window.matchMedia("(min-width: 861px)").matches && !document.body.classList.contains("sisi-tutup");
    return melayang && sisi ? sisi.getBoundingClientRect().right - map.getContainer().getBoundingClientRect().left : 0;
  }
  const isi = (p) => ({ paddingTopLeft: [p + ruangPanel(), p + 56], paddingBottomRight: [p, p] });

  async function muatBatas() {
    const data = await api("/api/batas");
    if (lapBatas) map.removeLayer(lapBatas);
    lapBatas = L.geoJSON(data, { pane: "batas", interactive: false, style: { color: "#8c98a6", weight: 1.4, dashArray: "5 5", fill: false, opacity: 0.9 } });
    if (visibel.batas) lapBatas.addTo(map);
    return lapBatas.getBounds();
  }

  async function muatSegmen(params) {
    const token = ++tokenSegmen;
    const data = await api("/api/segmen", params);
    if (token !== tokenSegmen) return null; // ada permintaan yang lebih baru
    const bayang = L.geoJSON(data, { pane: "bayang", interactive: false, style: gayaBayang });
    const segmen = L.geoJSON(data, {
      pane: "segmen", renderer: rSegmen, style: gayaSegmen,
      onEachFeature: (f, layer) => kaitkan(f, layer, (e, p) => {
        L.popup({ maxWidth: 300, className: "pop" }).setLatLng(e.latlng).setContent(isiPopup(p, e.latlng, arahSegmen(f.geometry))).openOn(map);
        kembali.pilihRuas(p.idruas, e.latlng);
        FotoLokasi.strip(e.latlng.lat, e.latlng.lng, p.nm_ruas, arahSegmen(f.geometry)); // deretan foto di bawah peta, seperti Google Maps
      }),
    });
    grupSegmen.clearLayers();
    grupSegmen.addLayer(bayang);
    grupSegmen.addLayer(segmen);
    grupHasil.eachLayer((l) => l.options && l.options.dinamis && l.bringToFront());
    return { data, batas: segmen.getBounds() };
  }

  async function muatRuas(params) {
    const token = ++tokenRuas;
    const data = await api("/api/ruas", params);
    if (token !== tokenRuas) return;
    const lap = L.geoJSON(data, {
      pane: "segmen", renderer: rSegmen, style: gayaRuas,
      onEachFeature: (f, layer) => kaitkan(f, layer, (e, p) => kembali.pilihRuas(p.idruas, e.latlng)),
    });
    grupRuas.clearLayers();
    grupRuas.addLayer(lap);
    lap.bringToBack(); // ruas digambar di bawah segmen
  }

  function atur(nama, nyala) {
    visibel[nama] = nyala;
    if (nama === "perbaikan") return aturPerbaikan(nyala);
    if (nama === "laporan") return aturLaporan(nyala);
    const grup = { segmen: grupSegmen, ruas: grupRuas, batas: lapBatas }[nama];
    if (!grup) return;
    if (nyala) grup.addTo(map); else map.removeLayer(grup);
    if (nama === "ruas" && nyala) grupRuas.eachLayer((l) => l.bringToBack && l.bringToBack());
  }

  // ---------------------------------------------------------------- titik perbaikan DBMPR
  async function aturPerbaikan(nyala) {
    const leg = ctrlLegenda && ctrlLegenda.getContainer().querySelector(".leg-perbaikan");
    if (leg) leg.hidden = !nyala;
    if (!nyala) { map.removeLayer(grupPerbaikan); return; }
    if (!perbaikanDimuat) {
      const data = await api("/api/perbaikan");
      const r = L.canvas({ pane: "hasil", padding: 0.3, tolerance: 5 });
      grupPerbaikan.addLayer(L.geoJSON(data, {
        pointToLayer: (f, ll) => L.circleMarker(ll, { renderer: r, pane: "hasil", radius: 4.5, color: "#FFFFFF", weight: 1.5, fillColor: "#1E88E5", fillOpacity: 1 }),
        onEachFeature: (f, l) => {
          const p = f.properties, k = p.kondisi_survei && INFO[p.kondisi_survei];
          l.bindTooltip(`<strong>Perbaikan DBMPR, ${tglPerbaikan(p.tanggal)}</strong><br>${esc(p.pekerjaan)}<br>${esc(p.nm_ruas)}`, { className: "tip", opacity: 1 });
          l.bindPopup(() => `<div class="pop-nama">${esc(p.nm_ruas)}</div><div class="pop-kab">${esc(judul(p.kab_kota))}</div>
            <div class="pop-baris"><span>Tanggal perbaikan</span><span>${tglPerbaikan(p.tanggal)}</span></div>
            <div class="pop-baris"><span>Pekerjaan</span><span>${esc(p.pekerjaan)}</span></div>
            ${p.lokasi ? `<div class="pop-baris"><span>Lokasi</span><span>${esc(p.lokasi)}</span></div>` : ""}
            ${k ? `<div class="pop-baris"><span>Kondisi survei Jan 2021</span><span class="chip" style="background:${k.warna};color:${k.teks}">${k.nama}</span></div>` : ""}
            <div class="pop-foto-pb">${[["Sebelum", p.foto_sebelum], ["Sesudah", p.foto_sesudah]].filter(([, u]) => u)
              .map(([n, u]) => `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="Foto ${n.toLowerCase()} perbaikan" loading="lazy"><span>${n}</span></a>`).join("")}</div>
            <div class="pop-cap">Dokumentasi pemeliharaan DBMPR Jawa Barat (Temanjabar)</div>`, { maxWidth: 300, className: "pop" });
        },
      }));
      perbaikanDimuat = true;
    }
    if (visibel.perbaikan) grupPerbaikan.addTo(map);
  }

  // ---------------------------------------------------------------- laporan warga
  const NAMA_JENIS_LAPOR = { sudah_diperbaiki: "Sudah diperbaiki", sedang_diperbaiki: "Sedang diperbaiki", masih_rusak: "Masih rusak", kerusakan_baru: "Kerusakan baru" };
  const NAMA_RUSAK = { lubang: "lubang", retak: "retak", bergelombang: "bergelombang", amblas: "amblas", aspal_terkelupas: "aspal terkelupas", genangan: "genangan", longsor: "longsor", lainnya: "lainnya" };
  async function aturLaporan(nyala, fokus) {
    const leg = ctrlLegenda && ctrlLegenda.getContainer().querySelector(".leg-laporan");
    if (leg) leg.hidden = !nyala;
    if (!nyala) { map.removeLayer(grupLaporan); return; }
    const data = await api("/api/laporan");
    grupLaporan.clearLayers();
    grupLaporan.addLayer(L.geoJSON(data, {
      pointToLayer: (f, ll) => L.marker(ll, {
        pane: "hasil",
        icon: L.divIcon({ className: `pin-lapor ${f.properties.jenis} ${f.properties.status}`, html: "<i></i>", iconSize: [26, 34], iconAnchor: [13, 32], popupAnchor: [0, -28] }),
      }),
      onEachFeature: (f, l) => {
        const p = f.properties, k = p.kondisi && INFO[p.kondisi], ks = p.kondisi_survei && INFO[p.kondisi_survei];
        const terverifikasi = p.status === "terverifikasi";
        l.bindTooltip(`<strong>Laporan warga: ${NAMA_JENIS_LAPOR[p.jenis] || p.jenis}</strong><br>${esc(p.nm_ruas || "")} · ${tglPerbaikan(p.tanggal_amati)}`, { className: "tip", opacity: 1 });
        l.bindPopup(() => `<div class="pop-nama">Laporan warga #${p.id}</div><div class="pop-kab">${esc(p.nm_ruas || "")}, ${esc(judul(p.kab_kota || ""))}</div>
          <div class="pop-baris"><span>Status</span><span class="status-lap ${p.status}">${terverifikasi ? "terverifikasi PU" : "menunggu verifikasi"}</span></div>
          <div class="pop-baris"><span>Laporan</span><span>${NAMA_JENIS_LAPOR[p.jenis] || p.jenis}</span></div>
          ${k ? `<div class="pop-baris"><span>Kondisi menurut warga</span><span class="chip" style="background:${k.warna};color:${k.teks}">${k.nama}</span></div>` : ""}
          ${ks ? `<div class="pop-baris"><span>Kondisi survei Jan 2021</span><span class="chip" style="background:${ks.warna};color:${ks.teks}">${ks.nama}</span></div>` : ""}
          ${p.kerusakan && p.kerusakan.length ? `<div class="pop-baris"><span>Kerusakan</span><span>${p.kerusakan.map((x) => NAMA_RUSAK[x] || x).join(", ")}${p.ukuran ? ` (${p.ukuran})` : ""}</span></div>` : ""}
          <div class="pop-baris"><span>Diamati</span><span>${tglPerbaikan(p.tanggal_amati)}${p.nama ? ` oleh ${esc(p.nama)}` : ""}</span></div>
          ${p.keterangan ? `<p class="pop-ket">${esc(p.keterangan)}</p>` : ""}
          <div class="pop-foto-pb">${p.foto.map((u, i) => `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="Foto laporan ${i + 1}" loading="lazy"></a>`).join("")}</div>
          <div class="pop-cap">Laporan warga lewat SIKOJAB. Belum tentu sama dengan data resmi sampai diverifikasi petugas PU/DBMPR.</div>`, { maxWidth: 300, className: "pop" });
      },
    }));
    if (visibel.laporan) grupLaporan.addTo(map);
    if (fokus) map.setView([fokus.lat, fokus.lng], Math.max(map.getZoom(), 15));
    return data.features.length;
  }

  const bukaPopupSegmen = (latlng, props, arah = 0) => {
    FotoLokasi.strip(latlng.lat, latlng.lng, props.nm_ruas, arah);
    return L.popup({ maxWidth: 300, className: "pop" }).setLatLng(latlng).setContent(isiPopup(props, latlng, arah)).openOn(map);
  };

  function sorotRuas(geometri) {
    grupSorot.clearLayers();
    if (!geometri) return;
    grupSorot.addLayer(L.geoJSON(geometri, { pane: "sorot", interactive: false, style: gayaSorot }));
  }

  const zoomKe = (bbox, maxZoom = 15) => map.fitBounds([[bbox[1], bbox[0]], [bbox[3], bbox[2]]], { ...isi(40), maxZoom });
  const zoomBatas = (b) => b && b.isValid() && map.fitBounds(b, isi(20));

  // ---------- alat: jalan rusak di sekitar titik ----------
  function pilihTitik(aksi) { aksiKlikTitik = aksi; map.getContainer().classList.add("mode-titik"); }
  function batalPilihTitik() { aksiKlikTitik = null; map.getContainer().classList.remove("mode-titik"); }

  // gaya seleksi: semuanya memakai warna "berlawanan" (warnaPilih)
  const gayaLingkaran = () => ({ color: warnaPilih, weight: 2.5, opacity: 1, dashArray: "8 6", fillColor: warnaPilih, fillOpacity: 0.1 });
  const gayaAkurasi = () => ({ color: warnaPilih, weight: 1, opacity: 0.55, fillColor: warnaPilih, fillOpacity: 0.07 });
  const gayaTitik = () => ({ color: "#ffffff", weight: 2.5, fillColor: warnaPilih, fillOpacity: 1, radius: 7 });
  const gayaHalo = () => ({ color: warnaPilih, weight: tebalSekarang() + 7, opacity: 0.85, lineCap: "round", lineJoin: "round" });

  function terapkanWarnaPilih() {
    if (ref.lingkaran) ref.lingkaran.setStyle(gayaLingkaran());
    if (ref.akurasi) ref.akurasi.setStyle(gayaAkurasi());
    if (ref.titik) ref.titik.setStyle(gayaTitik());
    ref.halo.forEach((h) => h.setStyle(h.options.style));
  }

  // opsi.akurasi (meter) = lingkaran ketidakpastian lokasi GPS; opsi.fit = geser peta ke area hasil
  function tampilHasil(data, { akurasi = null, fit = true } = {}) {
    grupHasil.clearLayers();
    grupLokasi.clearLayers();
    hasilPerId.clear();
    ref = { lingkaran: null, akurasi: null, titik: null, halo: [] };
    const c = [data.pusat.lat, data.pusat.lng];
    ref.lingkaran = L.circle(c, { pane: "hasil", radius: data.radius_m, interactive: false, ...gayaLingkaran() });
    grupHasil.addLayer(ref.lingkaran);
    if (akurasi && akurasi > 1) {
      ref.akurasi = L.circle(c, { pane: "hasil", radius: akurasi, interactive: false, ...gayaAkurasi() });
      grupLokasi.addLayer(ref.akurasi);
    }
    ref.titik = L.circleMarker(c, { pane: "hasil", interactive: false, ...gayaTitik() });
    grupLokasi.addLayer(ref.titik);
    for (const f of data.features) {
      const gayaGaris = () => ({ color: INFO[f.properties.kondisi].warna, weight: tebalSekarang() + 1, opacity: 1, lineCap: "round" });
      const halo = L.geoJSON(f, { pane: "sorot", interactive: false, style: gayaHalo });
      const garis = L.geoJSON(f, { pane: "segmen", renderer: rSegmen, style: gayaGaris });
      garis.options.dinamis = true;
      garis.on("click", (e) => {
        if (aksiKlikTitik) return;
        L.DomEvent.stopPropagation(e);
        bukaPopupSegmen(e.latlng, f.properties, arahSegmen(f.geometry));
      });
      grupHasil.addLayer(halo); grupHasil.addLayer(garis);
      garis.bringToFront();
      ref.halo.push(halo);
      hasilPerId.set(f.id, garis);
    }
    if (fit) map.fitBounds(L.latLng(c).toBounds(data.radius_m * 2), isi(30));
  }
  function bersihHasil() {
    grupHasil.clearLayers(); grupLokasi.clearLayers(); hasilPerId.clear();
    ref = { lingkaran: null, akurasi: null, titik: null, halo: [] };
  }
  function fokusHasil(id) {
    const g = hasilPerId.get(id);
    if (!g) return;
    const garis = g.getLayers()[0];
    const titik = garis.getLatLngs();
    // pop-up dibuka setelah peta selesai bergeser, agar geser-otomatisnya tidak bentrok dengan animasi zoom
    map.once("moveend", () =>
      bukaPopupSegmen(titik[Math.floor(titik.length / 2)], garis.feature.properties, arahSegmen(garis.feature.geometry))); // titik di jalan
    map.fitBounds(g.getBounds(), { ...isi(70), maxZoom: 15 });
  }
  const jarakMeter = (a, b) => map.distance([a.lat, a.lng], [b.lat, b.lng]);

  const ukuran = () => map && map.invalidateSize();

  return { init, ubahDasar, aturLaporan, segarkanGaya, muatBatas, muatSegmen, muatRuas, atur, sorotRuas, zoomKe, zoomBatas, bukaPopupSegmen,
           pilihTitik, batalPilihTitik, tampilHasil, bersihHasil, fokusHasil, jarakMeter, ukuran,
           get peta() { return map; } };
})();
