# Goal produk: CRM WhatsApp yang sederhana

Dokumen ini merangkum **untuk apa** fork ini dibuat, **apa yang sudah
jadi**, **apa yang belum**, dan **prinsip** yang dipakai saat menambah
fitur. Detail teknis tiap fitur ada di dokumen yang ditautkan.

## Tujuan

Membangun CRM WhatsApp Business untuk tim penjualan dan layanan
pelanggan di Indonesia, setara dengan Cekat dari sisi fitur, tetapi
**alurnya lebih sederhana**: admin bisa memasang, memahami, dan mengubah
pengaturan tanpa pelatihan panjang.

Inti alurnya:

1. Pelanggan menghubungi lewat WhatsApp (atau channel lain).
2. **AI membalas pertama**, menjawab dari basis pengetahuan bisnis.
3. Saat perlu manusia, percakapan **diserahkan ke agen** dan dibagikan
   otomatis (routing).
4. Semua aktivitas **tercatat otomatis**, sehingga laporan per agen dan
   dashboard insight terisi tanpa input manual.
5. Asal setiap lead (iklan, media sosial, tautan kampanye) **terlacak**,
   sehingga pemilik bisnis tahu channel mana yang menghasilkan.

## Dasar teknis

- Basis kode: [ArnasDon/wacrm](https://github.com/ArnasDon/wacrm)
  (lisensi MIT), Next.js 16 + Supabase (Postgres + Auth).
- Fork: `Legion8-gt/Sw-wacrm`. Perubahan database selalu lewat migrasi di
  `supabase/migrations`.
- Bahasa antarmuka lewat `messages/<locale>.json` (Bahasa Indonesia di
  `messages/id.json`, aktif dengan `NEXT_PUBLIC_APP_LOCALE=id`).

## Yang sudah jadi

Fitur bawaan wacrm (inbox bersama, kontak, pipeline, broadcast template
Meta, otomasi, asisten AI dengan basis pengetahuan, API publik) tetap
ada. Yang ditambahkan di fork ini:

| Fitur | Ringkasan | Dokumen |
|---|---|---|
| AI balas pertama → agen | Balasan otomatis AI dengan batas per percakapan dan serah terima ke manusia (bawaan wacrm), disambung ke routing | [routing-reports-attribution.md](./routing-reports-attribution.md) |
| Routing otomatis | Bergiliran atau yang paling sedikit chat; opsi hanya agen online dan batas chat terbuka | [routing-reports-attribution.md](./routing-reports-attribution.md) |
| Log aktivitas otomatis | Setiap kejadian percakapan dicatat (`conversation_events`) | [routing-reports-attribution.md](./routing-reports-attribution.md) |
| Laporan per agen + dashboard insight | Waktu respons, chat ditangani, grafik tren harian | [routing-reports-attribution.md](./routing-reports-attribution.md) |
| Pelacakan sumber lead | Tautan pelacak `/l/<slug>`, kode ref, `utm_campaign`, channel pertama kontak | [routing-reports-attribution.md](./routing-reports-attribution.md) |
| Otomasi yang mudah dibaca | Ringkasan alur dalam bahasa sehari-hari di daftar dan builder | [automations.md](./automations.md) |
| Antarmuka Bahasa Indonesia | Seluruh UI diterjemahkan | `messages/id.json` |
| Tema oranye lembut | Tema default, nyaman di mata, mode terang dan gelap | — |
| QuickStart | Panduan langkah awal di dashboard untuk akun baru | — |
| Saldo broadcast (wallet) | Klien isi saldo di muka lewat Xendit; biaya template dipotong per pesan. Tagihan Meta tetap dibayar lewat metode pembayaran WABA | [broadcast-wallet.md](./broadcast-wallet.md) |
| Siap untuk aplikasi mobile | `/api/v1` menerima token pengguna, tabel perangkat untuk push | [mobile-app.md](./mobile-app.md) |
| Inbox omnichannel | Widget chat website, DM dan komentar Instagram/Facebook, komentar YouTube dan TikTok | [omnichannel.md](./omnichannel.md) |

## Yang belum

- **Uji koneksi API sungguhan**: Meta (IG/FB), YouTube, dan TikTok belum
  diuji dengan kredensial asli.
- **App Review Meta** dan verifikasi Google: tanpa ini, hanya akun yang
  punya peran di aplikasi yang bisa menghubungkan channel.
- **DM TikTok**: butuh persetujuan Business Messaging API dari TikTok.
- **Media di channel non-WhatsApp**: balasan masih teks saja.
- **Aplikasi mobile**: backend sudah siap, aplikasinya (rencana Expo)
  belum dibuat.
- **Deploy self-hosted di VPS**: sedang dikerjakan terpisah.
- **Tarif Meta**: tarif Indonesia di rate card perlu dicocokkan lagi
  dengan tarif resmi Meta yang terbaru.

## Prinsip

1. **Sederhana dulu.** Satu pengaturan lebih baik daripada langkah
   berulang di setiap alur (contoh: routing otomatis menggantikan langkah
   "tugaskan agen" di tiap flow). Default harus langsung masuk akal.
2. **Mudah diubah nanti.** Teks ada di file terjemahan, tarif di tabel,
   aturan di pengaturan, bukan tertanam di kode. Fitur baru ikut model
   yang sudah ada (contoh: otomasi tetap "satu pemicu + daftar langkah").
3. **Bisa dipahami admin.** Setiap alur dan pengaturan punya ringkasan
   dalam bahasa sehari-hari.
4. **Data tercatat otomatis.** Laporan berasal dari aktivitas yang
   tercatat sendiri, bukan dari input agen.
5. **Tidak merusak yang lama.** Fitur baru bawaannya mati atau aman
   (contoh: routing default *Off*, `BILLING_MODE=off`), sehingga instalasi
   yang sudah jalan tidak berubah perilakunya.
6. **Dokumentasi ikut kode.** Setiap fitur besar punya halaman di
   `docs/` yang menjelaskan cara kerja dan cara memperluasnya.
