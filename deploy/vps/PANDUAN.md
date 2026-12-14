# Panduan pasang CRM di VPS sendiri

Semua berjalan di satu VPS milik Anda: aplikasi CRM, database
(Supabase self-host: Postgres, login, penyimpanan file, realtime),
HTTPS otomatis, tugas terjadwal, dan backup harian. Tidak ada yang
disimpan di Supabase Cloud.

```
Internet ──► Caddy (HTTPS, port 80/443)
               ├─ /auth, /rest, /realtime, /storage ──► Supabase (di VPS)
               └─ semua halaman lain ─────────────────► Aplikasi CRM
Jobs: cron otomasi tiap menit, ambil komentar YouTube/TikTok, backup tiap malam
```

## 1. Yang perlu disiapkan

| Kebutuhan | Keterangan |
|---|---|
| VPS | Ubuntu 22.04 atau 24.04, **minimal 2 vCPU + 4 GB RAM** (lebih lega 8 GB), disk 40 GB+. Contoh penyedia lokal: IDCloudHost, Biznet Gio, DewaWeb, Niagahoster/Hostinger VPS. |
| Domain | Misalnya `crm.tokoanda.com`. Bisa subdomain dari domain yang sudah ada. |
| Akses | Login `root` (atau user dengan `sudo`) lewat SSH. |

Skrip akan menambahkan swap 4 GB otomatis kalau RAM di bawah 7 GB,
supaya proses build tidak kehabisan memori.

## 2. Arahkan domain ke VPS

Di panel DNS domain Anda, buat **A record**:

| Type | Name | Value |
|---|---|---|
| A | `crm` (atau nama subdomain pilihan) | IP publik VPS |

Tunggu beberapa menit sampai aktif. Cek dari komputer: `ping crm.tokoanda.com`
harus menampilkan IP VPS. Kalau memakai Cloudflare, set awan ke **abu-abu
(DNS only)** dulu sampai sertifikat HTTPS terbit.

## 3. Pasang (sekali saja, ±15–25 menit)

Login ke VPS lewat SSH, lalu jalankan baris per baris:

```bash
apt update && apt install -y git curl openssl
git clone https://github.com/Legion8-gt/Sw-wacrm.git /opt/crm
cd /opt/crm/deploy/vps
./crm install
```

Anda akan ditanya dua hal: **domain** (contoh `crm.tokoanda.com`) dan
**email** (untuk sertifikat HTTPS). Sisanya otomatis:

1. memasang Docker,
2. mengunduh konfigurasi resmi Supabase,
3. membuat semua password dan kunci rahasia secara acak di file `.env`,
4. membangun aplikasi,
5. menyalakan semua layanan dan membuat tabel database.

Kalau repo GitHub Anda privat, `git clone` akan meminta login: pakai
username GitHub dan **Personal Access Token** (bukan password) sebagai
password.

Setelah selesai, buka `https://crm.tokoanda.com`. **Akun pertama yang
mendaftar menjadi pemilik.** Daftarkan diri Anda sekarang juga.

> **Penting:** salin isi `/opt/crm/deploy/vps/.env` ke password manager
> atau tempat aman. Kalau file ini hilang, data yang terenkripsi (token
> WhatsApp, kunci AI) tidak bisa dibuka lagi.

## 4. Isi kunci WhatsApp / Meta

Buka file pengaturan:

```bash
cd /opt/crm/deploy/vps
nano .env
```

Gulir ke bagian **CRM — pengaturan aplikasi** di bawah, isi:

- `META_APP_SECRET` dan `META_APP_ID` (Meta for Developers → App
  Settings → Basic).
- Opsional: `GOOGLE_CLIENT_ID/SECRET` (YouTube), `TIKTOK_APP_ID/SECRET`,
  `XENDIT_*` (top up saldo broadcast).

Simpan (Ctrl+O, Enter, Ctrl+X), lalu `./crm restart`.

Alamat webhook yang dimasukkan di Meta:

| Untuk | Callback URL | Verify token |
|---|---|---|
| WhatsApp | `https://DOMAIN/api/whatsapp/webhook` | diisi di CRM: Pengaturan → WhatsApp |
| Instagram & Facebook | `https://DOMAIN/api/channels/meta/webhook` | nilai `META_CHANNELS_VERIFY_TOKEN` di `.env` (juga ditampilkan di akhir instalasi) |

## 5. Pemakaian sehari-hari

Semua perintah dijalankan dari folder `/opt/crm/deploy/vps`:

| Perintah | Fungsi |
|---|---|
| `./crm status` | Lihat apakah semua layanan sehat |
| `./crm logs app` | Lihat log aplikasi (Ctrl+C untuk keluar). Ganti `app` dengan `jobs`, `db`, `auth`, `caddy` |
| `./crm restart` | Mulai ulang setelah mengubah `.env` |
| `./crm update` | Ambil versi terbaru dari GitHub: backup dulu, build ulang, jalankan migrasi |
| `./crm backup` | Backup sekarang juga |
| `./crm backups` | Daftar file backup |
| `./crm restore backups/crm-….tar.gz` | Kembalikan data dari backup |
| `./crm studio` | Cara membuka Supabase Studio (lihat isi database) |
| `./crm stop` / `./crm start` | Matikan / nyalakan semuanya |

Setelah VPS restart, semua layanan menyala sendiri.

## 6. Tugas terjadwal (sudah otomatis)

Kontainer `jobs` menjalankan:

- **tiap menit**: langkah *Tunggu* di otomasi dan flow
  (`/api/automations/cron`, `/api/flows/cron`),
- **tiap 3 menit**: ambil komentar YouTube/TikTok (`/api/channels/poll`,
  atur dengan `POLL_EVERY_MINUTES`),
- **tiap malam jam 02.00 WIB**: backup (atur dengan `BACKUP_HOUR`,
  `TZ`).

Tidak perlu memasang cron di VPS. Kalau ada yang gagal, terlihat di
`./crm logs jobs`.

## 7. Backup

Setiap malam dibuat file `backups/crm-TANGGAL-JAM.tar.gz` berisi:
seluruh data CRM, akun login, dan semua file (lampiran chat, avatar,
media flow). File lebih lama dari 14 hari dihapus (`BACKUP_KEEP_DAYS`).

**Simpan salinan di luar VPS.** Kalau VPS rusak, backup di dalamnya ikut
hilang. Cara paling mudah, dari komputer Anda (Mac/Linux/Windows
PowerShell):

```bash
scp root@IP-VPS:/opt/crm/deploy/vps/backups/crm-*.tar.gz .
```

Atau otomatis ke Google Drive / S3 / Backblaze dengan
[rclone](https://rclone.org) (`rclone copy backups remote:crm-backup`
di crontab VPS).

### Pindah VPS / memulihkan

1. Di VPS baru: lakukan langkah 2–3 dengan domain yang sama, lalu
   **salin `.env` lama** ke `/opt/crm/deploy/vps/.env` *sebelum*
   `./crm install` (agar kunci enkripsi sama).
2. Salin file backup ke `/opt/crm/deploy/vps/backups/`.
3. `./crm restore backups/crm-….tar.gz` dan ketik `HAPUS` untuk
   konfirmasi.

## 8. Email (lupa password, undangan)

Secara bawaan, pendaftaran tidak butuh konfirmasi email
(`ENABLE_EMAIL_AUTOCONFIRM=true`), jadi CRM langsung bisa dipakai tanpa
server email. Agar fitur **lupa password** bekerja, isi pengaturan SMTP di
bagian atas `.env` (misalnya dari Brevo, Mailgun, atau Gmail SMTP):

```env
SMTP_ADMIN_EMAIL=noreply@tokoanda.com
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASS=...
SMTP_SENDER_NAME=CRM Toko Anda
ENABLE_EMAIL_AUTOCONFIRM=false
```

lalu `./crm restart`.

## 9. Keamanan

- Hanya port **22, 80, 443** yang perlu terbuka. Database dan Studio
  tidak bisa diakses dari internet.
- Aktifkan firewall: `ufw allow 22 && ufw allow 80 && ufw allow 443 && ufw enable`.
- Update keamanan Ubuntu otomatis: `apt install -y unattended-upgrades`.
- Pakai login SSH dengan key, bukan password, kalau memungkinkan.

## 10. Kalau ada masalah

| Gejala | Cek |
|---|---|
| Browser bilang sertifikat tidak aman / tidak bisa dibuka | DNS belum mengarah ke VPS, atau port 80/443 diblokir firewall penyedia. Lihat `./crm logs caddy`. |
| Halaman error 502 | Aplikasi masih menyala atau gagal. `./crm status`, lalu `./crm logs app`. |
| Build gagal "out of memory" | Pastikan swap aktif (`free -h`). Tutup proses lain dan jalankan `./crm update` lagi. |
| Pesan WhatsApp tidak masuk | Callback URL di Meta harus `https://DOMAIN/api/whatsapp/webhook` dan `META_APP_SECRET` benar. |
| Otomasi dengan "Tunggu" tidak jalan | `./crm logs jobs` — harus tidak ada baris error `HTTP 401/503`. |

## Untuk developer

- `docker-compose.yml`, `volumes/` dan `supabase.env.example` diunduh
  dari repo resmi `supabase/supabase` (folder `docker/`) pada commit
  yang dikunci di `SUPABASE_REF` dalam skrip `crm`. Penyesuaian kita
  ada di `docker-compose.crm.yml`: tanpa pooler, edge functions dan
  imgproxy (hemat RAM), gateway dan Studio tidak dipublikasikan, plus
  layanan `app`, `caddy`, `jobs` dan `migrate`.
- **Memperbarui Supabase:** ganti `SUPABASE_REF` ke commit baru,
  bandingkan `docker/CHANGELOG.md` upstream, lalu `./crm update`
  (backup dibuat otomatis sebelum apa pun berubah).
- Migrasi dicatat di `supabase_migrations.schema_migrations`, tabel yang
  sama dengan Supabase CLI. `./crm migrate --status` menampilkan
  daftar yang sudah/belum jalan.
- Backup = `pg_dump` skema `public` + data `public`, `auth`, `storage`,
  plus arsip folder storage. Restore hanya ke instalasi kosong (`./crm
  restore` mengosongkannya dulu).
