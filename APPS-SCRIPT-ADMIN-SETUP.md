# Setup login admin melalui Google Apps Script

## Perubahan yang disiapkan

- `admin.html`, `admin.css`, dan `admin.js` berisi tampilan login username/password, logout, sesi persisten 30 hari yang diperpanjang saat dipakai, serta pembacaan data admin lewat `google.script.run`.
- `apps-script-admin-auth.gs` berisi fungsi server untuk login, validasi/logout sesi, pembatasan percobaan login, pembacaan sheet admin, penyimpanan order produk/game ke `ARSIP`, penyimpanan nomor token ke sheet `ARSIP`, pembaruan status transaksi, dan pengaturan aplikasi pengirim setelah sesi diverifikasi.
- Pengaturan aplikasi pengirim (nama aplikasi dan biaya flat) tersimpan di Script Properties melalui panel; nilai awal biaya tiap aplikasi adalah Rp0 dan dapat diubah dari **Pengaturan aplikasi**. Pilihan aplikasi pada transaksi disimpan ke kolom `APLIKASI PENGIRIM` di sheet `Transfer`; kolom baru dibuat di ujung sheet saat aplikasi pertama kali disimpan. Laba transfer dihitung sebagai jumlah bayar - (nominal transfer + biaya aplikasi).
- Tombol **Akses web pelanggan** mengatur buka/tutup halaman produk, game, dan transfer. Status serta keterangan penutupan tersimpan di Script Properties; saat OFF, halaman publik menampilkan keterangan yang diedit admin dan endpoint `doPost` menolak order baru. Halaman yang masih terbuka memeriksa status secara berkala.
- Panel rekap menampilkan ringkasan transaksi, kartu transaksi responsif, salin ID/nomor, ubah status, edit catatan, dan cetak struk thermal 58 mm. Perubahan status ditulis ke Google Sheets; edit detail lainnya tetap tersimpan lokal di browser/perangkat.
- Cetak Bluetooth dijalankan pada halaman HTTPS mandiri `https://aryasukadanas.github.io/nkjayacell/admin-printer.html`, bukan di iframe Google Apps Script. Tombol cetak membuka halaman itu dengan ID transaksi dan sumber sheet sebagai parameter. Halaman printer mencari ID tersebut di CSV publik spreadsheet, menampilkan pratinjau struk, lalu mengirimkannya ke printer Bluetooth melalui browser yang mendukung Web Bluetooth. Halaman printer menyediakan tombol untuk kembali ke panel admin dan hanya mencetak struk transaksi.

Panel HTML ini harus dibuka dari deployment Apps Script, bukan dari file statis/Live Server. Source Apps Script yang ada di akun Google Anda tidak otomatis berubah ketika file lokal diedit.

## Instal panel admin seperti aplikasi (PWA)

PWA admin adalah halaman pembuka `admin-app.html` yang di-host bersama website statis; halaman ini membuka panel Apps Script dan halaman printer mandiri. PWA menyimpan launcher saja, bukan data transaksi atau login offline.

1. Upload `index.html`, `index2.html`, `gameml.html`, `site-access.js`, `admin-app.html`, `admin-app.webmanifest`, `admin-app-192.png`, `admin-app-512.png`, `icon.png`, dan `sw.js` versi terbaru ke root hosting website HTTPS. Publikasikan `admin-printer.html` terbaru pada repository GitHub Pages `aryasukadanas/nkjayacell` di path yang menghasilkan URL printer di bawah. Jangan buka PWA dari URL Google Apps Script atau `file://`.
2. Buka URL `https://alamat-website-anda/admin-app.html` di Android Chrome atau iPhone Safari. Pastikan halaman menampilkan status service worker berhasil.
3. Android: tekan **Instal aplikasi** jika browser menawarkannya. Jika tombol menampilkan petunjuk, gunakan menu Chrome → **Instal aplikasi** atau **Tambahkan ke layar utama**. iPhone: menu **Bagikan** Safari → **Tambahkan ke Layar Utama**.
4. Buka `https://aryasukadanas.github.io/nkjayacell/admin-printer.html` di Chrome Android untuk memastikan halaman printer bisa dibuka. Hubungkan printer di halaman itu untuk menguji Web Bluetooth.
5. Login di panel admin. Ikon cetak membuka web printer di `https://aryasukadanas.github.io/nkjayacell/admin-printer.html?id=...&source=...`.
6. Halaman printer mengambil data terbaru dari tab spreadsheet sesuai sumber, mencari kecocokan ID transaksi, lalu menampilkan pratinjau. Bila browser sudah memiliki izin printer, halaman mencoba menyambung ulang dan mencetak otomatis. Jika belum, tekan **Cetak struk ke printer thermal** dan pilih printer Bluetooth saat diminta.

Pastikan `admin-printer.html` terbaru sudah dipublikasikan ke GitHub Pages. CSV spreadsheet harus dapat diakses publik agar halaman printer dapat mencari ID transaksi. Pengiriman menggunakan potongan Bluetooth kecil dan jeda untuk menjaga keutuhan struk panjang; jika gagal, pratinjau tetap tersedia untuk dicoba lagi setelah printer tersambung.

Gunakan hanya URL halaman printer milik website yang Anda percaya, karena data transaksi pada struk dikirim ke domain itu. Tidak semua printer Bluetooth kompatibel: perangkat harus menyediakan koneksi Bluetooth GATT yang dapat ditulis ESC/POS. Panel dan transaksi tetap memerlukan internet.

## Memasang ke project Apps Script

1. Di editor Apps Script, salin isi terbaru `apps-script-admin-auth.gs` ke file `.gs` panel admin. Fungsi `saveProductOrder` diperlukan agar checkout yang dijalankan di HtmlService dapat menulis order langsung ke `ARSIP`.
2. Buat file HTML bernama `admin`. Salin isi `admin.html` ke file tersebut. Kode `<?!= ... ?>` di dalamnya harus tetap ada.
3. Buat file HTML bernama `admin-css`. Salin isi `admin.css` ke dalam file tersebut, dibungkus dengan `<style>` dan `</style>`.
4. Buat file HTML bernama `admin-js`. Salin isi `admin.js` ke dalam file tersebut, dibungkus dengan `<script>` dan `</script>`.
5. Salin logika terbaru dari `apps-script-transfer-endpoint.gs` ke project penerima untuk memperbarui `doGet(e)` dan `doPost(e)`. Jangan membuat `doGet` atau `doPost` kedua. Endpoint `doGet` tetap melayani riwayat `?nomor=...` serta halaman admin `?page=admin`, dan juga menyediakan pemeriksaan publik `?action=siteAccess`; `doPost` menolak order baru ketika akses web OFF. Handler `doPost(e)` menerima payload checkout `FormData` dan menyimpan order ke sheet. Pastikan kode handler terbaru disimpan dan versi Web app sudah di-deploy.
6. Di **Project Settings → Script Properties**, tambahkan:
   - `ADMIN_USERNAME` — username admin pilihan Anda.
   - `ADMIN_PASSWORD` — password admin yang kuat. Jangan simpan password di file source.
   - `ADMIN_SHEET_PLN` — nama tab sheet PLN yang sebenarnya, jika bukan `NAMA PLN`.
7. Saat menyimpan struk token di panel, nomor token ditulis sebagai teks ke kolom I (`SERIAL NUMBER`) pada baris transaksi di `ARSIP`, sehingga digit awal dan nomor panjang tetap terjaga. Kolom J tetap untuk jumlah daya. Jika header kolom I bukan header serial token yang dikenal, penyimpanan ditolak agar data lain tidak tertimpa. Detail struk lainnya tetap lokal di browser.
8. Simpan project lalu deploy ulang sebagai **Web app**, jalankan sebagai akun pemilik spreadsheet, dan beri akses kepada pengguna yang perlu membuka halaman login. Buka deployment dengan `?page=admin`.
9. Jika perlu, ganti tautan `index.html` pada template admin dengan URL homepage website Anda; tautan relatif tersebut tidak otomatis menuju file website dari domain Apps Script.

Order baru ditulis dengan status awal `proses`, sesuai validasi data pada kolom G sheet `ARSIP`; label pembayaran tetap digunakan pada pesan WhatsApp dan riwayat lokal. Saat nomor token disimpan, fungsi `saveAdminTokenNumber` memvalidasi sesi admin dan ID transaksi unik, lalu menulis nomor sebagai teks ke kolom I (`SERIAL NUMBER`) tanpa mengubah kolom J untuk jumlah daya. Header kolom I yang tidak sesuai akan ditolak agar data lain tidak tertimpa. Saat dropdown status diubah, fungsi `updateAdminTransactionStatus` memvalidasi sesi admin, mencari ID transaksi yang unik, lalu memperbarui sel status dengan nilai yang cocok dengan pilihan validasi sel. Saat status menjadi `SUKSES`, waktu lokal beserta zona waktu perangkat admin dikirim ke Apps Script dan disimpan sebagai `WAKTU SUKSES`. Header status harus bernama `STATUS` atau `STATUS TRANSAKSI` dan berada di kolom G untuk `ARSIP` atau kolom J untuk `Transfer`. ID kosong/duplikat atau posisi kolom berbeda akan ditolak. Setelah fungsi Apps Script dan file admin diperbarui, deploy versi baru.

## Catatan cakupan dan keamanan

Tombol akses web menutup halaman layanan publik dan memblokir pengiriman order melalui `doPost`, tetapi tidak menonaktifkan CSV ARSIP/Transfer/PLN di `config.js`. URL CSV yang masih dipublikasikan tetap dapat dibaca siapa pun tanpa login; password panel maupun tombol OFF **tidak** membuat isi sheet tersebut privat. Untuk menutup akses CSV, lookup pelanggan perlu dipindahkan ke API yang hanya mengembalikan hasil yang diperlukan, lalu publikasi CSV terkait dihentikan.

Jangan membagikan password admin atau token sesi. Sesi disimpan di browser sampai logout, dan kedaluwarsa setelah 30 hari tanpa aktivitas.
