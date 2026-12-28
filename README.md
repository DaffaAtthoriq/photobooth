# Picute Studio — Photostrip Web App

Aplikasi Web Photostrip yang ringan, responsif, dan ramah VPS kecil (bahkan 1 vCPU / 512 MB–1 GB RAM).

## Fitur Utama
- **Photostrip Booth (`/`)**:
  - Mendukung layout **3 Foto Vertikal (`900 × 2380 px`)** dan **4 Foto Grid 2×2 (`1200 × 1800 px`)** secara otomatis.
  - Pilihan kategori strip, timer countdown (`3s`, `5s`, `10s`, `0s`), mirror & switch kamera, retake per slot, upload foto dari galeri, dan 5 filter warna ringan.
  - **Download JPEG** (95%, resolusi penuh) & **Download PDF** (siap cetak 300 DPI) — diproses 100% di browser pengguna tanpa membebani server.
- **Admin Panel (`/admin`)**:
  - Tambah strip baru cukup drag & drop file PNG (otomatis mendeteksi lubang foto & otomatis melubangi kotak foto putih hasil export Photoshop!).
  - Hapus strip 1 klik.
  - Tambah, hapus, dan pindah kategori strip.

## Menjalankan Secara Lokal
Di Terminal, jalankan perintah berikut. Saat diminta, ketik password admin baru (tidak akan terlihat), lalu tekan Enter.

```bash
printf 'Password admin: '; read -rs ADMIN_PASSWORD; echo; export ADMIN_PASSWORD
chmod +x start.sh
./start.sh
```
Atau langsung:
```bash
uv run uvicorn app.server:app --host 0.0.0.0 --port 8080
```
- Photobooth: `http://localhost:8080`
- Admin Panel: `http://localhost:8080/admin`
- Atur password admin melalui environment variable `ADMIN_PASSWORD` sebelum menjalankan server.

## Deploy Ringan ke VPS + Domain
1. Pasang `uv` (atau Python 3.10+) di VPS, jalankan server di port lokal `127.0.0.1:8080` via `systemd` dengan `ADMIN_PASSWORD=...`.
2. Pasang **Caddy** sebagai reverse proxy + SSL/HTTPS otomatis (wajib agar kamera browser aktif di domainmu):
   ```caddyfile
   domainkamu.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```
3. Arahkan DNS A-record domain ke IP VPS — selesai!
