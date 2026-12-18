// ==========================================
// LOGIKA TRANSFER BANK - NK JAYA CELL (V3.1 LIVE DATABASES)
// ==========================================

// [FIX] Hapus deklarasi URL yang berulang. Semua URL akan diambil dari config.js.
let databaseAdminBank = [];
let databasePelangganSheet = []; // Menampung data nama pemilik rekening dari spreadsheet
let databaseArsip = []; // [NEW] Menampung data status transaksi dari sheet arsip
let databaseArsipHeaders = [];
let focusAfterAlert = null;
const riwayatTransferTerpilih = new Set();
const BATAS_KYC_TRANSFER = 2000000;
const BATAS_WAKTU_TRANSFER_MS = 5 * 60 * 1000;
let timerHitungMundurRiwayatTransfer = null;
const fallbackBankList = [
    'ALLO BANK', 'BCA', 'BLU BCA', 'BNI', 'BRI', 'BSI', 'DANA', 'GOPAY',
    'JAGO', 'JENIUS', 'LINKAJA', 'MANDIRI', 'NEOBANK', 'OVO', 'SEABANK', 'SHOPEEPAY'
].map(bank => ({ bank, min: 0, max: 0, fee: 5000 }));

/**
 * Fungsi pembantu untuk memecah baris CSV dengan aman meskipun ada tanda koma di dalam nama/teks
 */
function parseCSVRow(row) {
    let insideQuote = false;
    let entries = [];
    let entry = '';
    
    for (let i = 0; i < row.length; i++) {
        let char = row[i];
        if (char === '"') {
            insideQuote = !insideQuote;
        } else if (char === ',' && !insideQuote) {
            entries.push(entry.trim());
            entry = '';
        } else {
            entry += char;
        }
    }
    entries.push(entry.trim());
    return entries;
}

function nilaiTransferSheet(cols, aliases, fallbackIndex = -1) {
    const normalizedAliases = aliases.map(alias => alias.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const index = normalizedAliases.map(alias => databaseArsipHeaders.indexOf(alias)).find(index => index >= 0);
    return String(cols[index === undefined ? fallbackIndex : index] || '').replace(/^"|"$/g, '').trim();
}

function normalisasiIdTransfer(value) {
    return String(value ?? '')
        .replace(/[\s'"`\uFEFF]/g, '')
        .trim()
        .toUpperCase();
}

function ambilNominalTransferArsip(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : 0;

    let teks = String(value ?? '').trim().replace(/[^0-9,.-]/g, '');
    if (!teks) return 0;

    const posisiTitik = teks.lastIndexOf('.');
    const posisiKoma = teks.lastIndexOf(',');
    if (posisiTitik >= 0 && posisiKoma >= 0) {
        const pemisahDesimal = posisiTitik > posisiKoma ? '.' : ',';
        teks = teks.replace(pemisahDesimal === '.' ? /,/g : /\./g, '').replace(pemisahDesimal, '.');
    } else if (posisiTitik >= 0 || posisiKoma >= 0) {
        const pemisah = posisiTitik >= 0 ? '.' : ',';
        const bagianDesimal = teks.length - teks.lastIndexOf(pemisah) - 1;
        teks = bagianDesimal > 0 && bagianDesimal <= 2
            ? teks.replace(pemisah, '.')
            : teks.replace(new RegExp(`\\${pemisah}`, 'g'), '');
    }

    const nominal = Number(teks);
    return Number.isFinite(nominal) ? Math.round(nominal) : 0;
}

/**
 * Mengambil data tarif admin dan data riwayat/pelanggan dari Google Sheets
 */
async function fetchTarifAdminBank() {
    console.log("Memulai sinkronisasi database transfer (V2 Caching)...");

    // [OPTIMASI] 1. Muat data bank dari cache lokal terlebih dahulu untuk tampilan instan
    const cacheBankAdmin = localStorage.getItem('nk_cache_bank_admin');
    if (cacheBankAdmin) {
        console.log("Memuat daftar bank dari cache lokal...");
        const rowsBank = cacheBankAdmin.split(/\r?\n/);
        databaseAdminBank = rowsBank.map(row => {
            if (!row.trim()) return null;
            const cols = parseCSVRow(row);
            return { bank: cols[0]?.toUpperCase(), min: parseInt(cols[1]) || 0, max: parseInt(cols[2]) || 0, fee: parseInt(cols[3]) || 0 };
        }).filter(item => item && item.bank);
        renderDaftarBank(); // Render dropdown secepatnya
    }

    // 2. Lanjutkan mengambil data terbaru dari Google Sheets di latar belakang
    try {
        const [resBank, resPelanggan, resArsip] = await Promise.all([
            fetch(ADMIN_BANK_URL),
            fetch(SHEET_REKENING_URL),
            fetch(SHEET_TRANSFER_URL)
        ]);

        if (!resBank.ok) throw new Error(`Daftar bank tidak dapat diakses (${resBank.status})`);

        // [OPTIMASI] 3. Proses dan perbarui data bank jika ada perubahan
        const textBank = await resBank.text();
        const rowsBank = textBank.split(/\r?\n/).slice(1);
        
        databaseAdminBank = rowsBank.map(row => {
            if (!row.trim()) return null;
            const cols = parseCSVRow(row); 
            return { 
                bank: cols[0]?.toUpperCase(), 
                min: parseInt(cols[1]) || 0, 
                max: parseInt(cols[2]) || 0, 
                fee: parseInt(cols[3]) || 0 
            };
        }).filter(item => item !== null && item.bank !== "" && item.bank !== undefined);
        
        const newBankDataString = rowsBank.join('\n');
        if (newBankDataString !== localStorage.getItem('nk_cache_bank_admin_raw')) {
            console.log("Pembaruan data bank terdeteksi. Menyimpan ke cache dan me-render ulang.");
            localStorage.setItem('nk_cache_bank_admin_raw', newBankDataString); // Simpan data mentah untuk perbandingan
            localStorage.setItem('nk_cache_bank_admin', rowsBank.join('\n')); // Simpan data bersih untuk render
            renderDaftarBank(); // Render ulang jika ada data baru
        }

        // 4. Proses data lainnya seperti biasa
        const textPelanggan = await resPelanggan.text();
        const rowsPelanggan = textPelanggan.split(/\r?\n/).slice(1);
        databasePelangganSheet = rowsPelanggan.flatMap(row => {
            if (!row.trim()) return null;
            const cols = parseCSVRow(row);
            return [[0, 1, 2], [4, 5, 6]].map(([nomorIndex, namaIndex, bankIndex]) => ({
                norek: cols[nomorIndex]?.replace(/\D/g, '').trim(),
                nama: cols[namaIndex]?.replace(/"/g, '').trim().toUpperCase(),
                bank: cols[bankIndex]?.replace(/"/g, '').trim().toUpperCase()
            }));
        }).flat().filter(item => item && item.norek && item.nama);
        console.log("Database Nama Rekening dimuat:", databasePelangganSheet.length, "entri.");

        // 5. [NEW] Proses Data Arsip Status Transaksi
        const textArsip = await resArsip.text();
        const rowsArsip = textArsip.split(/\r?\n/);
        databaseArsipHeaders = rowsArsip[0] ? parseCSVRow(rowsArsip[0]).map(value => value.replace(/^"|"$/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')) : [];
        databaseArsip = rowsArsip.slice(1).map(row => {
            if (!row.trim()) return null;
            return parseCSVRow(row);
        }).filter(Boolean);
        console.log("Database Arsip Status dimuat:", databaseArsip.length, "transaksi.");

    } catch (e) {
        console.error("Gagal sinkron database bank/pelanggan:", e);
        if (databaseAdminBank.length === 0) {
            databaseAdminBank = fallbackBankList;
            renderDaftarBank();
        }
    }
    cekNamaPemilikRekening(document.getElementById('no-rekening')?.value || '');
    perbaruiBadgeRiwayatTransfer();
}

/**
 * Menampilkan daftar bank ke dalam dropdown select
 */
function renderDaftarBank() {
    const selectEl = document.getElementById('bank-tujuan');
    if (!selectEl) return;

    // Hancurkan instance TomSelect yang ada jika ada, untuk pembaruan
    if (selectEl.tomselect) {
        selectEl.tomselect.destroy();
    }

    const listBank = [...new Set(databaseAdminBank.map(item => item.bank.toUpperCase()))];

    if (listBank.length === 0) {
        selectEl.innerHTML = '<option value="">Daftar bank tidak tersedia</option>';
        return;
    }

    // Inisialisasi Tom-Select
    new TomSelect(selectEl, {
        create: false,
        sortField: {
            field: "text",
            direction: "asc"
        },
        placeholder: 'PILIH BANK / E-WALLET TUJUAN', // Hapus spasi di awal
        options: listBank.map(bank => ({
            value: bank,
            text: bank
        })),
        onChange: function() {
            // [FIX] Panggil hitungTotal setiap kali bank diganti untuk update biaya admin
            hitungTotal();
        },
        render: {
            option: function(data, escape) {
                // Mendapatkan path ikon berdasarkan nama bank (pastikan nama file ikon sesuai)
                const iconPath = `img/bank/${data.value.toLowerCase().replace(/ /g, '-')}.png`;
                return `<div class="flex items-center gap-3 p-2">
                            <img src="${iconPath}" class="w-8 h-5 object-contain" alt="${escape(data.text)}" onerror="this.style.display='none'">
                            <span class="font-bold text-sm">${escape(data.text)}</span>
                        </div>`;
            },
            item: function(item, escape) {
                const iconPath = `img/bank/${item.value.toLowerCase().replace(/ /g, '-')}.png`;
                return `<div class="flex items-center gap-2">
                            <img src="${iconPath}" class="w-6 h-4 object-contain" alt="${escape(item.text)}" onerror="this.style.display='none'">
                            <span>${escape(item.text)}</span>
                        </div>`;
            }
        }
    });
}

/**
 * Format Nomor Rekening otomatis memberikan spasi setiap 4 digit
 */
function formatSpasiRekening(value) {
    let v = value.replace(/\s+/g, '').replace(/[^0-9]/gi, '');
    let matches = v.match(/\d{4,16}/g);
    let match = matches && matches[0] || '';
    let parts = [];

    for (let i = 0, len = match.length; i < len; i += 4) {
        parts.push(match.substring(i, i + 4));
    }

    if (parts.length > 0) {
        return parts.join(' ');
    } else {
        return v;
    }
}

/**
 * Membaca buku kontak bawaan Handphone (Android / iOS terupdate)
 */
async function pilihDariKontak() {
    const norekEl = document.getElementById('no-rekening');
    
    if ('contacts' in navigator && 'select' in navigator.contacts) {
        try {
            const props = ['name', 'tel'];
            const opts = { multiple: false };
            const contacts = await navigator.contacts.select(props, opts);
            
            if (contacts.length > 0 && contacts[0].tel && contacts[0].tel.length > 0) {
                let nomorMentah = contacts[0].tel[0].replace(/\D/g, '');
                if(norekEl) {
                    norekEl.value = formatSpasiRekening(nomorMentah);
                    cekNamaPemilikRekening(nomorMentah);
                }
            }
        } catch (err) {
            console.error("Gagal membuka buku kontak:", err);
            alert("Gagal memuat kontak atau izin ditolak.");
        }
    } else {
        alert("Fitur ambil kontak tidak didukung oleh browser/perangkat ini. Silakan ketik manual.");
    }
}

/**
 * SINKRONISASI UTAMA: Mencocokkan nomor rekening otomatis dengan database Live Spreadsheet
 * Menampilkan teks nama tepat di bawah input nomor rekening tujuan
 */
function cekNamaPemilikRekening(nomorMentah) {
    const validArea = document.getElementById('rekening-valid');
    const namaLabel = document.getElementById('nama-pemilik-terdeteksi');
    const rincianBank = document.getElementById('rincian-bank');
    const rincianNorek = document.getElementById('rincian-no-rekening');
    const rincianNama = document.getElementById('rincian-nama');
    const namaBaruBox = document.getElementById('input-nama-baru-box');
    const inputNamaBaru = document.getElementById('nama-pelanggan-baru');

    let bank = document.getElementById('bank-tujuan')?.value || "";
    const cleanNorek = nomorMentah.replace(/\s+/g, '').replace(/\D/g, '');

    if (cleanNorek.length < 5) {
        if (validArea) validArea.classList.add('hidden');
        if (namaBaruBox) namaBaruBox.classList.add('hidden');
        if (rincianBank) rincianBank.innerText = bank || '-';
        if (rincianNorek) rincianNorek.innerText = '-';
        if (rincianNama) rincianNama.innerText = '-';
        return;
    }

    const dataKetemu = databasePelangganSheet.find(p => p.norek === cleanNorek);

    if (dataKetemu) {
        if (dataKetemu.bank) {
            bank = pilihBankRekeningOtomatis(dataKetemu.bank) || dataKetemu.bank;
        }

        // Jika Rekening Sudah Terdaftar di Spreadsheet
        if (validArea && namaLabel) {
            namaLabel.innerText = dataKetemu.nama;
            validArea.classList.remove('hidden');
        }
        if (namaBaruBox) {
            namaBaruBox.classList.add('hidden'); // Sembunyikan input nama manual
        }
    } else {
        // Jika Rekening Belum Ada di Spreadsheet (Pelanggan Baru)
        if (validArea && namaLabel) {
            namaLabel.innerText = "PELANGGAN BARU";
            validArea.classList.remove('hidden');
        }
        if (namaBaruBox) {
            namaBaruBox.classList.remove('hidden'); // TAMPILKAN input nama manual
        }
    }

    const namaKetik = inputNamaBaru ? inputNamaBaru.value.trim().toUpperCase() : '';
    if (rincianBank) rincianBank.innerText = bank || '-';
    if (rincianNorek) rincianNorek.innerText = formatSpasiRekening(cleanNorek);
    if (rincianNama) rincianNama.innerText = dataKetemu ? dataKetemu.nama : namaKetik || 'PELANGGAN BARU';
    if (!dataKetemu && inputNamaBaru && !namaKetik && rincianNama) {
        rincianNama.classList.add('payment-receipt__placeholder');
    } else if (rincianNama) {
        rincianNama.classList.remove('payment-receipt__placeholder');
    }
}

function pilihBankRekeningOtomatis(jenisBank) {
    const selectEl = document.getElementById('bank-tujuan');
    const jenisNormal = String(jenisBank || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!selectEl || !jenisNormal) return '';

    const bankDipilih = selectEl.tomselect ? selectEl.tomselect.getValue() : selectEl.value;
    const bankDipilihNormal = String(bankDipilih || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (bankDipilihNormal === jenisNormal) return bankDipilih;

    const bankTerdaftar = databaseAdminBank.find(item =>
        String(item.bank || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') === jenisNormal
    );
    if (!bankTerdaftar) return '';

    if (selectEl.tomselect) {
        selectEl.tomselect.setValue(bankTerdaftar.bank, true);
    } else {
        const option = Array.from(selectEl.options).find(item =>
            String(item.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') === jenisNormal
        );
        if (!option) return '';
        selectEl.value = option.value;
    }

    hitungTotal();
    return selectEl.tomselect ? selectEl.tomselect.getValue() : selectEl.value;
}

/**
 * Format Angka menjadi Pemisah Titik (Ribuan)
 */
function formatRibuan(angka) {
    let number_string = angka.replace(/[^,\d]/g, '').toString(),
        split = number_string.split(','),
        sisa = split[0].length % 3,
        rupiah = split[0].substr(0, sisa),
        ribuan = split[0].substr(sisa).match(/\d{3}/gi);

    if (ribuan) {
        let separator = sisa ? '.' : '';
        rupiah += separator + ribuan.join('.');
    }
    return split[1] != undefined ? rupiah + ',' + split[1] : rupiah;
}

function bulatkanNominalTransfer(nominal) {
    return Math.ceil(nominal / 1000) * 1000;
}

function minimalNominalTransfer(bank) {
    const bankNormalized = String(bank || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return ['DANA', 'GOPAY', 'SHOPEEPAY'].includes(bankNormalized) ? 1000 : 10000;
}

function validasiStrukturNIK(nik) {
    if (!/^\d{16}$/.test(nik)) {
        return { valid: false, message: 'NIK harus terdiri dari 16 digit angka.' };
    }
    if (/^(\d)\1{15}$/.test(nik)) {
        return { valid: false, message: 'NIK tidak boleh berisi digit yang sama semua.' };
    }

    const provinsi = Number(nik.slice(0, 2));
    if (provinsi < 11 || provinsi > 96) {
        return { valid: false, message: 'Kode provinsi NIK harus antara 11 sampai 96.' };
    }
    if (nik.slice(2, 4) === '00') {
        return { valid: false, message: 'Kode kabupaten/kota NIK tidak boleh 00.' };
    }
    if (nik.slice(4, 6) === '00') {
        return { valid: false, message: 'Kode kecamatan NIK tidak boleh 00.' };
    }

    let tanggalLahir = Number(nik.slice(6, 8));
    if (tanggalLahir > 40) tanggalLahir -= 40;
    if (tanggalLahir < 1 || tanggalLahir > 31) {
        return { valid: false, message: 'Tanggal lahir pada NIK tidak valid.' };
    }

    const bulanLahir = Number(nik.slice(8, 10));
    if (bulanLahir < 1 || bulanLahir > 12) {
        return { valid: false, message: 'Bulan lahir pada NIK tidak valid.' };
    }
    if (nik.slice(12, 16) === '0000') {
        return { valid: false, message: 'Nomor urut NIK tidak boleh 0000.' };
    }

    return { valid: true, message: 'Struktur NIK valid.' };
}

function tampilkanStatusNIK() {
    const nikInput = document.getElementById('nikPengirim');
    const nikStatus = document.getElementById('nikStatus');
    const nikWrapper = document.getElementById('nikPengirim-wrap');
    if (!nikInput || !nikStatus || !nikWrapper) return;

    const nik = nikInput.value;
    let state;
    if (nik.length < 16) {
        state = {
            textClass: 'text-yellow-600',
            border: '#facc15',
            message: `NIK ${nik.length}/16 digit.`
        };
    } else {
        const validation = validasiStrukturNIK(nik);
        state = validation.valid
            ? { textClass: 'text-green-600', border: '#22c55e', message: validation.message }
            : { textClass: 'text-red-600', border: '#ef4444', message: validation.message };
    }

    nikWrapper.style.borderColor = state.border;
    nikStatus.classList.remove('text-yellow-600', 'text-green-600', 'text-red-600');
    nikStatus.classList.add(state.textClass);
    nikStatus.textContent = state.message;
}

function sinkronkanKycTransfer(nominal) {
    const section = document.getElementById('kyc-section');
    if (!section) return;

    const diwajibkan = nominal >= BATAS_KYC_TRANSFER;
    section.classList.toggle('hidden', !diwajibkan);
    ['namaPengirim', 'nikPengirim', 'hpPengirim', 'tujuanTransaksi'].forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;
        input.required = diwajibkan;
        if (!diwajibkan) input.value = '';
    });

    if (diwajibkan) {
        tampilkanStatusNIK();
        return;
    }

    const nikStatus = document.getElementById('nikStatus');
    const nikWrapper = document.getElementById('nikPengirim-wrap');
    if (nikStatus) {
        nikStatus.textContent = '';
        nikStatus.classList.remove('text-yellow-600', 'text-green-600', 'text-red-600');
    }
    if (nikWrapper) nikWrapper.style.borderColor = '';
}

function ambilIdentitasPengirim(nominal) {
    if (nominal < BATAS_KYC_TRANSFER) return null;

    const nama = document.getElementById('namaPengirim');
    const nik = document.getElementById('nikPengirim');
    const hp = document.getElementById('hpPengirim');
    const tujuan = document.getElementById('tujuanTransaksi');
    const fields = [
        [nama, 'Nama lengkap sesuai KTP wajib diisi.'],
        [nik, 'NIK KTP wajib diisi.'],
        [hp, 'No. HP/WhatsApp pengirim wajib diisi.'],
        [tujuan, 'Keperluan transfer wajib diisi.']
    ];

    for (const [input, message] of fields) {
        if (!input || !input.value.trim()) {
            showAlert('IDENTITAS PENGIRIM WAJIB', 'DATA KYC BELUM LENGKAP!', [message], false, input);
            return null;
        }
    }

    const nikValue = nik.value.trim();
    const nikValidation = validasiStrukturNIK(nikValue);
    if (!nikValidation.valid) {
        showAlert(
            'IDENTITAS PENGIRIM TIDAK VALID',
            'PERIKSA KEMBALI NIK KTP!',
            [nikValidation.message],
            false,
            nik
        );
        return null;
    }

    return {
        nama: nama.value.trim(),
        nik: nikValue,
        hp: hp.value.trim(),
        tujuan: tujuan.value.trim()
    };
}

/**
 * Menghitung biaya admin secara otomatis berdasarkan Bank & Nominal
 */
function hitungAdminSpesifik() {
    const bankDipilih = document.getElementById('bank-tujuan')?.value.toUpperCase();
    const inputNominal = document.getElementById('nominal-transfer');
    
    const nominalRaw = inputNominal?.value.replace(/\./g, '') || "0";
    const nominal = bulatkanNominalTransfer(parseInt(nominalRaw) || 0);

    const tarif = databaseAdminBank.find(t => 
        t.bank === bankDipilih && 
        nominal >= t.min && 
        nominal <= t.max
    );

    return tarif ? tarif.fee : 5000;
}

/**
 * Menghitung Total dan Menyinkronkan Tampilan Rincian ke Bawah
 */
function hitungTotal() {
    const inputNominal = document.getElementById('nominal-transfer')?.value || "0";
    const nominalRaw = inputNominal.replace(/\./g, '');
    const nominal = bulatkanNominalTransfer(parseInt(nominalRaw) || 0);
    sinkronkanKycTransfer(nominal);
    
    const admin = hitungAdminSpesifik();
    const total = nominal + admin;

    const elRincianNominal = document.getElementById('rincian-nominal');
    const elRincianAdmin = document.getElementById('rincian-admin');
    const elRincianTotal = document.getElementById('rincian-total');
    const elRincianCatatanContainer = document.getElementById('rincian-catatan-container');
    const elRincianCatatan = document.getElementById('rincian-catatan');
    const elRincianContainer = document.getElementById('rincian-pembayaran-container');
    const catatan = document.getElementById('catatan-transfer')?.value.trim() || "";

    if (elRincianNominal) elRincianNominal.innerText = 'Rp ' + nominal.toLocaleString('id-ID');
    if (elRincianAdmin) elRincianAdmin.innerText = 'Rp ' + admin.toLocaleString('id-ID');
    if (elRincianTotal) elRincianTotal.innerText = 'Rp ' + total.toLocaleString('id-ID');
    if (elRincianCatatan) elRincianCatatan.innerText = catatan;
    if (elRincianCatatanContainer) {
        elRincianCatatanContainer.classList.toggle('hidden', !catatan);
    }

    const norekValue = document.getElementById('no-rekening')?.value || "";
    cekNamaPemilikRekening(norekValue);

    // [NEW] Logika untuk menampilkan rincian dengan animasi
    const bankDipilih = document.getElementById('bank-tujuan')?.value;
    const norekBersih = norekValue.replace(/\s+/g, '');

    if (elRincianContainer) {
        if (bankDipilih && norekBersih.length >= 5 && nominal >= minimalNominalTransfer(bankDipilih)) {
            elRincianContainer.classList.remove('hidden');
            elRincianContainer.classList.add('rincian-muncul');
        } else {
            elRincianContainer.classList.add('hidden');
            elRincianContainer.classList.remove('rincian-muncul');
        }
    }
}

/**
 * Menyimpan transaksi sukses ke riwayat lokal browser
 */
function simpanKeRiwayat(idTransaksi, bank, norek, nama, nominal, admin, catatan = '') {
    // [STANDALONE] Kembalikan logika riwayat transfer ke file ini.
    let riwayat = JSON.parse(localStorage.getItem('nk_transfer_history')) || [];
    
    const waktuHariIni = new Date();
    const tanggalFormat = waktuHariIni.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
    const jamFormat = waktuHariIni.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WITA';

    const transaksiBaru = {
        id: idTransaksi,
        nama: nama,
        bank: bank,
        norek: norek,
        tanggal: tanggalFormat,
        nominal: nominal,
        admin: admin, // Biaya admin juga disimpan
        waktu: jamFormat, // Waktu juga disimpan
        dibuatPada: waktuHariIni.getTime(),
        catatan
    };

    riwayat.unshift(transaksiBaru);
    // Simpan maksimal 20 riwayat terakhir untuk menjaga performa
    if (riwayat.length > 20) {
        riwayat = riwayat.slice(0, 20);
    }
    localStorage.setItem('nk_transfer_history', JSON.stringify(riwayat));
    perbaruiBadgeRiwayatTransfer();
}

function nilaiNominalRiwayat(value) {
    const nominal = Number(String(value ?? 0).replace(/[^0-9.-]/g, '').replace(/\.(?=.*\.)/g, ''));
    return Number.isFinite(nominal) ? nominal : 0;
}

function perbaruiRingkasanRiwayatTransfer() {
    const container = document.getElementById('daftar-riwayat');
    const ringkasan = document.getElementById('ringkasan-total-riwayat');
    if (!container || !ringkasan) return;

    let jumlah = 0;
    let total = 0;
    container.querySelectorAll('[data-history-checkbox]').forEach(checkbox => {
        const itemKey = decodeURIComponent(checkbox.dataset.historyKey || '');
        if (checkbox.checked) {
            riwayatTransferTerpilih.add(itemKey);
        } else {
            riwayatTransferTerpilih.delete(itemKey);
        }
    });

    container.querySelectorAll('[data-history-checkbox]').forEach(checkbox => {
        if (!checkbox.checked) return;
        jumlah += 1;
        total += Number(checkbox.dataset.historyTotal || 0);
    });

    ringkasan.innerHTML = `
        <div class="flex items-center justify-between gap-3">
            <label class="flex items-center gap-2 text-[10px] font-bold text-gray-600 cursor-pointer">
                <input type="checkbox" id="pilih-semua-riwayat" onchange="pilihSemuaRiwayatVisible(this)" class="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500">
                Pilih semua terlihat
            </label>
            <div class="text-right">
                <p class="text-[8px] uppercase text-gray-400 font-bold">${jumlah} transaksi dipilih</p>
                <p class="text-sm font-black text-indigo-600">Rp ${total.toLocaleString('id-ID')}</p>
            </div>
        </div>
    `;

    const selectAll = document.getElementById('pilih-semua-riwayat');
    if (selectAll) {
        const visibleCheckboxes = [...container.querySelectorAll('[data-history-checkbox]')];
        selectAll.checked = visibleCheckboxes.length > 0 && visibleCheckboxes.every(checkbox => checkbox.checked);
    }
}

function toggleRiwayatDipilih(checkbox) {
    const itemKey = decodeURIComponent(checkbox.dataset.historyKey || '');
    if (checkbox.checked) {
        riwayatTransferTerpilih.add(itemKey);
    } else {
        riwayatTransferTerpilih.delete(itemKey);
    }

    checkbox.closest('[data-history-card]')?.classList.toggle('ring-2', checkbox.checked);
    checkbox.closest('[data-history-card]')?.classList.toggle('ring-indigo-400', checkbox.checked);
    perbaruiRingkasanRiwayatTransfer();
}

function pilihSemuaRiwayatVisible(selectAll) {
    document.querySelectorAll('[data-history-checkbox]').forEach(checkbox => {
        checkbox.checked = selectAll.checked;
        toggleRiwayatDipilih(checkbox);
    });
    perbaruiRingkasanRiwayatTransfer();
}

function ambilWaktuDibuatRiwayatTransfer(item) {
    const waktuTersimpan = Number(item.dibuatPada);
    if (Number.isFinite(waktuTersimpan) && waktuTersimpan > 0) return waktuTersimpan;

    const tanggal = String(item.tanggal || '').match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
    const waktu = String(item.waktu || '').match(/(\d{1,2})[.:](\d{2})/);
    if (!tanggal || !waktu) return 0;

    const nomorBulan = {
        jan: 0, januari: 0, feb: 1, februari: 1, mar: 2, maret: 2,
        apr: 3, april: 3, mei: 4, jun: 5, juni: 5, jul: 6, juli: 6,
        agu: 7, agustus: 7, sep: 8, september: 8, okt: 9, oktober: 9,
        nov: 10, november: 10, des: 11, desember: 11
    };
    const bulan = nomorBulan[tanggal[2].toLowerCase()];
    if (bulan === undefined) return 0;

    const timestamp = new Date(
        Number(tanggal[3]),
        bulan,
        Number(tanggal[1]),
        Number(waktu[1]),
        Number(waktu[2])
    ).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
}

function statusFinalRiwayatTransfer(item, statusMap) {
    const noRekRiwayat = String(item.norek || '').replace(/\D/g, '');
    const statusSumber = statusMap[normalisasiIdTransfer(item.id)] || statusMap[noRekRiwayat] || 'PROSES';
    let statusFinal = statusSumber;

    if (statusFinal.includes('LUNAS') || statusFinal.includes('SUKSES')) statusFinal = 'SUKSES';
    if (statusFinal.includes('PENDING') || statusFinal.includes('PROSES') || statusFinal.includes('DIPROSES')) statusFinal = 'PROSES';
    if (statusFinal.includes('GAGAL') || statusFinal.includes('FAILED') || statusFinal.includes('EXPIRED')) statusFinal = 'GAGAL';

    const dibuatPada = ambilWaktuDibuatRiwayatTransfer(item);
    const deadline = dibuatPada > 0 ? dibuatPada + BATAS_WAKTU_TRANSFER_MS : 0;
    const sudahExpired = statusSumber.includes('EXPIRED')
        || (statusFinal === 'PROSES' && deadline > 0 && deadline <= Date.now());
    return {
        status: sudahExpired ? 'GAGAL' : statusFinal,
        sudahExpired,
        deadline
    };
}

function perbaruiBadgeRiwayatTransfer() {
    const badge = document.getElementById('badge-riwayat-transfer');
    const tombol = document.getElementById('btn-riwayat-transfer');
    if (!badge || !tombol) return;

    const riwayat = JSON.parse(localStorage.getItem('nk_transfer_history')) || [];
    const statusMap = {};
    databaseArsip.forEach(cols => {
        const idTransaksi = normalisasiIdTransfer(cols[0]);
        const nomorTujuan = cols[4]?.replace(/\D/g, '');
        const status = cols[9]?.trim().toUpperCase();
        if (idTransaksi && status) statusMap[idTransaksi] = status;
        if (nomorTujuan && status) statusMap[nomorTujuan] = status;
    });

    const jumlahProses = riwayat.reduce((jumlah, item) => (
        statusFinalRiwayatTransfer(item, statusMap).status === 'PROSES' ? jumlah + 1 : jumlah
    ), 0);
    badge.textContent = jumlahProses > 99 ? '99+' : String(jumlahProses);
    badge.classList.toggle('hidden', jumlahProses === 0);
    tombol.setAttribute(
        'aria-label',
        jumlahProses > 0 ? `Riwayat transfer, ${jumlahProses} transaksi dalam proses` : 'Riwayat transfer'
    );
}

function perbaruiHitungMundurRiwayatTransfer() {
    const hitungMundur = document.querySelectorAll('[data-transfer-countdown]');
    if (hitungMundur.length === 0) {
        if (timerHitungMundurRiwayatTransfer) {
            clearInterval(timerHitungMundurRiwayatTransfer);
            timerHitungMundurRiwayatTransfer = null;
        }
        return;
    }

    const sekarang = Date.now();
    const adaYangKedaluwarsa = [...hitungMundur].some(element => {
        const sisaMs = Number(element.dataset.deadline) - sekarang;
        if (sisaMs <= 0) return true;

        const sisaDetik = Math.ceil(sisaMs / 1000);
        const menit = Math.floor(sisaDetik / 60).toString().padStart(2, '0');
        const detik = (sisaDetik % 60).toString().padStart(2, '0');
        element.textContent = `${menit}:${detik}`;
        return false;
    });

    if (adaYangKedaluwarsa) renderRiwayatUI();
}

/**
 * Merender daftar riwayat ke HTML
 */
function renderRiwayatUI() {
    // [STANDALONE] Kembalikan fungsi render UI riwayat.
    const containerDaftar = document.getElementById('daftar-riwayat');
    if (!containerDaftar) return;

    const riwayat = JSON.parse(localStorage.getItem('nk_transfer_history')) || [];
    const searchId = normalisasiIdTransfer(document.getElementById('transfer-history-search-input')?.value);

    if (riwayat.length === 0 && !searchId) {
        containerDaftar.innerHTML = `
            <div class="text-center py-10 text-gray-400 italic text-xs bg-gray-50 rounded-2xl border border-dashed border-gray-200">
                <i class="fas fa-folder-open text-3xl mb-2 text-gray-300 block"></i>
                Belum ada riwayat transfer.
            </div>
        `;
        return;
    }

    // [NEW] Buat peta status terbaru dari databaseArsip
    const statusMap = {};
    const catatanMap = {};
    databaseArsip.forEach(cols => {
        // Struktur sheet Transfer: ID di kolom A, rekening di kolom E, status di kolom J.
        const idTransaksi = normalisasiIdTransfer(cols[0]);
        const nomorTujuan = cols[4]?.replace(/\D/g, '');
        const status = cols[9]?.trim().toUpperCase();
        const catatan = nilaiTransferSheet(cols, ['CATATAN PESAN PENERIMA', 'CATATAN', 'PESAN PENERIMA'], 10);
        if (idTransaksi && status) {
            statusMap[idTransaksi] = status;
        }
        if (idTransaksi && catatan) catatanMap[idTransaksi] = catatan;
        if (nomorTujuan && status) {
            statusMap[nomorTujuan] = status;
        }
    });

    const riwayatTerfilter = searchId
        ? riwayat.filter(item => {
            const idRiwayat = normalisasiIdTransfer(item.id);
            return idRiwayat.includes(searchId) && databaseArsip.some(cols =>
                normalisasiIdTransfer(cols[0]).includes(searchId)
            );
        })
        : riwayat;

    if (searchId) {
        const idLokal = new Set(riwayatTerfilter.map(item => normalisasiIdTransfer(item.id)));
        databaseArsip.forEach(cols => {
            const idTransaksi = nilaiTransferSheet(cols, ['ID TRANSAKSI', 'ID TRX', 'ID'], 0);
            const idNormal = normalisasiIdTransfer(idTransaksi);
            if (!idNormal.includes(searchId) || idLokal.has(idNormal)) return;
            const nominal = ambilNominalTransferArsip(nilaiTransferSheet(cols, ['TRANSFER', 'NOMINAL', 'NOMINAL TRANSFER', 'TOTAL TRANSFER', 'HARGA'], 6));
            riwayatTerfilter.push({
                id: idTransaksi,
                nama: nilaiTransferSheet(cols, ['NAMA', 'NAMA PEMILIK', 'PELANGGAN'], 5) || '-',
                bank: nilaiTransferSheet(cols, ['PRODUK/BANK', 'BANK', 'BANK TUJUAN'], 3) || '-',
                norek: nilaiTransferSheet(cols, ['NO REKENING', 'NOMOR REKENING', 'REKENING'], 4) || '-',
                catatan: nilaiTransferSheet(cols, ['CATATAN PESAN PENERIMA', 'CATATAN', 'PESAN PENERIMA'], 10),
                tanggal: nilaiTransferSheet(cols, ['TANGGAL', 'WAKTU', 'DATE'], 1),
                waktu: '',
                nominal,
                admin: ambilNominalTransferArsip(nilaiTransferSheet(cols, ['BIAYA', 'BIAYA ADMIN', 'ADMIN'], 7))
            });
        });
    }

    if (riwayatTerfilter.length === 0) {
        containerDaftar.innerHTML = `
            <div class="text-center py-10 text-gray-400 italic text-xs bg-gray-50 rounded-2xl border border-dashed border-gray-200">
                <i class="fas fa-search text-3xl mb-2 text-gray-300 block"></i>
                Tidak ada transaksi dengan ID tersebut.
            </div>
        `;
        return;
    }

    const riwayatHTML = riwayatTerfilter.map(item => {
        item.catatan = item.catatan || catatanMap[normalisasiIdTransfer(item.id)] || '';
        const { status: statusFinal, sudahExpired, deadline: deadlineTransfer } = statusFinalRiwayatTransfer(item, statusMap);
        const pengingatTransferHTML = statusFinal === "PROSES"
            ? `
                <div class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] font-bold text-amber-800">
                    <p><i class="fas fa-exclamation-circle mr-1"></i> Segera lakukan penyetoran ke admin agar transaksi dapat diproses.</p>
                    ${deadlineTransfer ? `<p class="mt-1">Batas waktu penyetoran: <span data-transfer-countdown data-deadline="${deadlineTransfer}" class="font-black tabular-nums">05:00</span></p>` : ''}
                </div>
            `
            : sudahExpired
                ? '<p class="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[10px] font-bold text-rose-700"><i class="fas fa-clock mr-1"></i> Expired — batas waktu penyetoran telah habis.</p>'
                : '';

        let badgeClass = "bg-amber-50 text-amber-700 border-amber-100 animate-pulse";
        let iconClass = "fa-spinner animate-spin";

        if (statusFinal === "SUKSES") {
            badgeClass = "bg-emerald-50 text-emerald-700 border-emerald-100";
            iconClass = "fa-check-circle";
        } else if (statusFinal === "GAGAL") {
            badgeClass = "bg-rose-50 text-rose-700 border-rose-100";
            iconClass = "fa-times-circle";
        } else if (statusFinal === "REFUND") {
            badgeClass = "bg-violet-50 text-violet-700 border-violet-100";
            iconClass = "fa-undo-alt";
        }

        // [FIX] Siapkan tombol struk agar selalu tampil, apa pun statusnya
        const itemJson = encodeURIComponent(JSON.stringify(item)).replace(/'/g, '%27');
        const itemKey = encodeURIComponent(normalisasiIdTransfer(item.id) || `${item.bank}|${item.norek}|${item.tanggal}|${item.waktu}`).replace(/'/g, '%27');
        const nominal = nilaiNominalRiwayat(item.nominal);
        const admin = nilaiNominalRiwayat(item.admin);
        const totalBayar = nominal + admin;
        const dipilih = riwayatTransferTerpilih.has(decodeURIComponent(itemKey));
        const tombolStrukHTML = `
            <button onclick="tampilkanStrukDariRiwayat(JSON.parse(decodeURIComponent('${itemJson}')), '${statusFinal}')" class="w-full text-center bg-emerald-600/10 text-emerald-600 text-[10px] font-bold py-2 rounded-xl hover:bg-emerald-600 hover:text-white transition-all mt-1 flex items-center justify-center gap-1.5">
                <i class="fas fa-receipt"></i> Lihat Struk
            </button>
        `;

        return `
        <div data-history-card class="p-3.5 bg-white border border-gray-100 rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.02)] space-y-2.5 text-left relative overflow-hidden ${dipilih ? 'ring-2 ring-indigo-400' : ''}">
            <div class="flex justify-between items-center">
                <div class="flex items-center gap-2">
                    <input type="checkbox" data-history-checkbox data-history-key="${itemKey}" data-history-total="${totalBayar}" onchange="toggleRiwayatDipilih(this)" ${dipilih ? 'checked' : ''} class="h-4 w-4 shrink-0 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500" aria-label="Pilih transaksi ${item.id || ''}">
                    <div class="text-[9px] text-gray-400 font-bold">ID: <span class="text-indigo-500">${item.id || '-'}</span></div>
                    <button onclick="copyToClipboard(this, '${item.id || ''}')" class="text-gray-400 hover:text-blue-600 text-xs p-1 rounded-full bg-gray-100 active:scale-90 transition-all" title="Salin ID">
                        <i class="far fa-copy"></i>
                    </button>
                </div>
                <span class="${badgeClass} px-2 py-0.5 rounded-lg font-black text-[9px] tracking-wide flex items-center gap-1 uppercase">
                    <i class="fas ${iconClass}"></i> ${statusFinal}
                </span>
            </div>
            <div class="font-extrabold text-gray-900 text-xs tracking-tight leading-snug uppercase">
                ${item.bank} - ${item.nama}
            </div>
            <div class="text-[9px] text-gray-400 font-semibold">
                ${item.tanggal || ''} - ${item.waktu || ''}
            </div>
            ${pengingatTransferHTML}
            <div class="flex justify-between items-end pt-1 border-t border-gray-50">
                <div class="text-[10px] text-gray-400 font-semibold">
                    No. Rek: <span class="text-gray-700 font-black tracking-wider">${item.norek}</span>
                </div>
                <div class="text-right">
                    <p class="text-[8px] uppercase text-gray-400 font-bold tracking-wider leading-none">Total Bayar</p>
                    <p class="text-xs font-black text-blue-600 mt-0.5">Rp ${totalBayar.toLocaleString('id-ID')}</p>
                </div>
            </div>
            <div class="grid grid-cols-2 gap-2">
                <button onclick="gunakanLagiDariRiwayat('${item.bank}', '${item.norek}', '${item.nama}')" class="w-full text-center bg-blue-600/10 text-blue-600 text-[10px] font-bold py-2 rounded-xl hover:bg-blue-600 hover:text-white transition-all mt-1 flex items-center justify-center gap-1.5">
                    <i class="fas fa-redo-alt"></i> Gunakan Lagi
                </button>
                ${tombolStrukHTML}
            </div>
        </div>
    `}).join('');

    containerDaftar.innerHTML = `
        <div id="ringkasan-total-riwayat" class="sticky top-0 z-10 mb-2 rounded-xl border border-indigo-100 bg-indigo-50/95 p-3 backdrop-blur-sm"></div>
        <div class="space-y-2.5">${riwayatHTML}</div>
        <div class="pt-2">
            <button onclick="bersihkanRiwayat()" class="w-full py-2 bg-gray-50 hover:bg-red-50 text-gray-400 hover:text-red-600 text-[10px] font-bold rounded-xl transition-colors border border-dashed">
                <i class="fas fa-trash-alt mr-1"></i> Bersihkan Riwayat Transfer
            </button>
        </div>
    `;
    perbaruiRingkasanRiwayatTransfer();
    perbaruiBadgeRiwayatTransfer();
    if (timerHitungMundurRiwayatTransfer) clearInterval(timerHitungMundurRiwayatTransfer);
    timerHitungMundurRiwayatTransfer = setInterval(perbaruiHitungMundurRiwayatTransfer, 1000);
    perbaruiHitungMundurRiwayatTransfer();
}

/**
 * Menghapus seluruh isi riwayat
 */
function bersihkanRiwayat() {
    showAlert(
        'BERSIHKAN RIWAYAT',
        'KONFIRMASI PENGHAPUSAN',
        ['Semua riwayat transfer di perangkat ini akan dihapus.'],
        true
    );
}

function konfirmasiBersihkanRiwayat() {
    localStorage.removeItem('nk_transfer_history');
    riwayatTransferTerpilih.clear();
    closeAlert();
    renderRiwayatUI();
}

/**
 * [NEW] Menampilkan modal peringatan kustom yang baru
 * @param {string} title - Judul utama modal.
 * @param {string} header - Judul di dalam kotak peringatan.
 * @param {string[]} listItems - Array berisi pesan-pesan yang akan ditampilkan sebagai daftar.
 */
function showAlert(title, header, listItems, isDeleteConfirmation = false, focusTarget = null) {
    // [ANIMASI] Logika untuk memunculkan modal dengan animasi
    const modal = document.getElementById('customModal');
    const modalTitle = modal.querySelector('.modal-title');
    const alertHeader = modal.querySelector('.alert-header span');
    const alertList = modal.querySelector('.alert-list');
    focusAfterAlert = focusTarget;

    if (modalTitle) modalTitle.innerText = title;
    if (alertHeader) alertHeader.innerText = header;

    if (alertList) {
        alertList.innerHTML = ''; // Kosongkan daftar sebelumnya
        listItems.forEach(itemText => {
            const li = document.createElement('li');
            li.textContent = itemText;
            alertList.appendChild(li);
        });
    }

    const actions = modal.querySelector('.modal-actions');
    if (actions) {
        actions.innerHTML = isDeleteConfirmation
            ? `<button type="button" class="btn-cancel" onclick="closeAlert()">BATAL</button><button type="button" class="btn-confirm btn-danger" onclick="konfirmasiBersihkanRiwayat()">BERSIHKAN</button>`
            : `<button type="button" class="btn-confirm" onclick="closeAlert()">OKE, SAYA MENGERTI</button>`;
    }

    modal.classList.add('is-open');
    modal.style.setProperty('transition', 'none', 'important');
    modal.style.setProperty('opacity', '1', 'important');
    modal.style.opacity = '1';
    if (modal.querySelector('.modal-card')) {
        modal.querySelector('.modal-card').style.transform = 'scale(1)';
    }
}

/**
 * [NEW] Menutup modal peringatan kustom
 */
function closeAlert() {
    // [ANIMASI] Logika untuk menutup modal dengan animasi
    const modal = document.getElementById('customModal');
    modal.classList.remove('is-open');
    modal.style.setProperty('transition', 'none', 'important');
    modal.style.setProperty('opacity', '0', 'important');
    const target = focusAfterAlert;
    focusAfterAlert = null;
    if (target) window.setTimeout(() => target.focus(), 0);
}

let transferSedangDiproses = false;

/**
 * [FIX] Memproses transaksi dan mengirimkan data akhir ke WhatsApp Admin (ANTI DOUBLE-CLICK + ANIMASI)
 */
async function prosesTransfer() {
    if (transferSedangDiproses) return;

    const bankEl = document.getElementById('bank-tujuan');
    const norekEl = document.getElementById('no-rekening');
    const nominalEl = document.getElementById('nominal-transfer');
    const catatanEl = document.getElementById('catatan-transfer');
    const namaPelangganEl = document.getElementById('nama-pemilik-terdeteksi');
    const inputNamaBaruEl = document.getElementById('nama-pelanggan-baru');
    const namaBaruBox = document.getElementById('input-nama-baru-box');

    const bank = bankEl ? bankEl.value : "";
    const norekDenganSpasi = norekEl ? norekEl.value : "";
    const norekTanpaSpasi = norekDenganSpasi.replace(/\s+/g, '');
    const catatan = catatanEl ? catatanEl.value.trim() : "";
    
    const nominalRaw = nominalEl ? nominalEl.value.replace(/\./g, '') : "0";
    const nominal = bulatkanNominalTransfer(parseInt(nominalRaw) || 0);
    const minimumNominal = minimalNominalTransfer(bank);
    if (nominalEl) nominalEl.value = formatRibuan(nominal.toString());
    sinkronkanKycTransfer(nominal);
    const admin = hitungAdminSpesifik();
    const total = nominal + admin;

    // Validasi input satu per satu untuk pesan error yang spesifik
    const pesanError = [];
    if (!bank) {
        pesanError.push("Pastikan Bank/E-wallet telah dipilih.");
    }
    if (norekTanpaSpasi.length < 5) {
        pesanError.push("No. Rekening Tujuan harus diisi (minimal 5 digit).");
    }
    if (nominal < minimumNominal) {
        pesanError.push(`Jumlah kirim minimal Rp ${minimumNominal.toLocaleString('id-ID')}.`);
    }

    if (pesanError.length > 0) {
        showAlert("VERIFIKASI GAGAL", "DATA BELUM LENGKAP!", pesanError);
        return;
    }

    const identitasPengirim = ambilIdentitasPengirim(nominal);
    if (nominal >= BATAS_KYC_TRANSFER && !identitasPengirim) return;

    // Tentukan nama pemilik akhir yang akan dipakai
    let namaPemilik = namaPelangganEl ? namaPelangganEl.innerText : "PELANGGAN BARU";
    
    // VALIDASI: Jika kolom input nama baru sedang aktif, user wajib mengisi nama!
    if (namaBaruBox && !namaBaruBox.classList.contains('hidden')) {
        const namaKetik = inputNamaBaruEl ? inputNamaBaruEl.value.trim().toUpperCase() : "";
        if (!namaKetik) {
            showAlert("NAMA WAJIB DIISI", "REKENING BARU TERDETEKSI!", ["Silakan isi kolom Nama Pemilik sesuai buku tabungan."]);
            if(inputNamaBaruEl) inputNamaBaruEl.focus();
            return;
        }
        namaPemilik = namaKetik; // Setel nama hasil ketikan manual pelanggan
    }

    transferSedangDiproses = true;

    // --- MULAI KUNCI TOMBOL & ANIMASI ---
    const btnTransfer = document.querySelector('button[onclick="prosesTransfer()"]');
    if (btnTransfer) {
        btnTransfer.disabled = true;
        btnTransfer.innerHTML = `<i class="fas fa-spinner animate-spin mr-2"></i> Memproses Transfer...`;
        btnTransfer.style.opacity = "0.6";
        btnTransfer.style.cursor = "not-allowed";
    }

    const idTransaksi = buatIdTransaksiUnik('TRF');
    let pesan = `✨ *NK JAYA CELL - TRANSFER BANK* ✨
==================================
*ID Transaksi: ${idTransaksi}*
Halo Admin, saya ingin melakukan transfer dengan rincian berikut:

📝 *DETAIL TRANSAKSI*
•💸*Kategori* : KIRIM UANG
•🏛️*Bank Tujuan* : ${bank}
•💳*No. Rekening* : \`${norekTanpaSpasi}\`
•👤*Nama Pemilik* : *${namaPemilik}*
${catatan ? `•📝*Catatan Pesan Penerima* : ${catatan}\n` : ''}
${identitasPengirim ? `🪪 *IDENTITAS PENGIRIM*\n• Nama Pengirim : ${identitasPengirim.nama}\n• NIK : \`${identitasPengirim.nik}\`\n• No. HP Pengirim : ${identitasPengirim.hp}\n• Keperluan Transfer : ${identitasPengirim.tujuan}\n\n` : ''}

💵 *RINCIAN BIAYA*
•💰*Nominal* : Rp ${nominal.toLocaleString('id-ID')}
•⚡*Biaya Admin* : Rp ${admin.toLocaleString('id-ID')}
-----------------------------------
💰 *TOTAL BAYAR : Rp ${total.toLocaleString('id-ID')}*
==================================

_Mohon segera diproses ya, terima kasih!_ 🙏✨`;
    
    const penyimpananTransaksi = simpanKeSpreadsheet(idTransaksi, namaPemilik, catatan, identitasPengirim);
    simpanKeRiwayat(idTransaksi, bank, norekDenganSpasi, namaPemilik, nominal, admin, catatan);

    const url = `https://wa.me/${WA_ADMIN}?text=${encodeURIComponent(pesan)}`;
    window.open(url, '_blank');
   
    // Reset Form Input
    if(norekEl) norekEl.value = "";
    if(nominalEl) nominalEl.value = "";
    if(catatanEl) catatanEl.value = "";
    if(inputNamaBaruEl) inputNamaBaruEl.value = "";
    if(namaBaruBox) namaBaruBox.classList.add('hidden');
    if(namaPelangganEl) namaPelangganEl.innerText = "-";
    hitungTotal();

    try {
        const idTersimpan = await penyimpananTransaksi;
        if (idTersimpan !== idTransaksi) {
            throw new Error('Server tidak mengonfirmasi penyimpanan transaksi.');
        }
    } catch (error) {
        console.error("Gagal menyimpan transfer ke Google Sheets:", error);
        window.alert(`Transaksi ${idTransaksi} tidak berhasil disimpan. Jangan kirim ulang sebelum memeriksa riwayat transaksi.`);
    } finally {
        transferSedangDiproses = false;
        if (btnTransfer) {
            btnTransfer.disabled = false;
            btnTransfer.innerHTML = `<i class="fab fa-whatsapp text-lg"></i> KIRIM DATA TRANSFER KE ADMIN`;
            btnTransfer.style.opacity = "1";
            btnTransfer.style.cursor = "pointer";
        }
    }
}
/**
 * [NEW] Menampilkan modal struk dengan data transaksi
 */
function tampilkanStruk(data) {
    // [STANDALONE] Kembalikan fungsi tampilkan struk.
    const modal = document.getElementById('struk-modal');
    if (!modal) return;

    // [NEW] Logika untuk mengubah judul dan warna struk berdasarkan status
    const judulEl = document.getElementById('struk-status-judul');
    if (data.status === 'SUKSES') {
        judulEl.innerText = 'TRANSFER BERHASIL';
        judulEl.className = 'font-black text-green-600 text-lg';
    } else if (data.status === 'GAGAL') {
        judulEl.innerText = 'TRANSFER GAGAL';
        judulEl.className = 'font-black text-red-600 text-lg';
    } else if (data.status === 'REFUND') {
        judulEl.innerText = 'TRANSFER REFUND';
        judulEl.className = 'font-black text-violet-600 text-lg';
    } else {
        judulEl.innerText = 'TRANSFER DIPROSES';
        judulEl.className = 'font-black text-amber-600 text-lg';
    }

    // Tampilkan tanggal dan waktu terpisah di struk dan hasil cetak.
    const tanggalStruk = document.getElementById('struk-tanggal');
    const waktuStruk = document.getElementById('struk-waktu');
    const bagianWaktu = pisahkanTanggalWaktuTransfer(data.tanggal || new Date().toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short' }));
    if (tanggalStruk) tanggalStruk.innerText = bagianWaktu.tanggal;
    if (waktuStruk) waktuStruk.innerText = bagianWaktu.waktu;
    const bankTujuan = data.bank || '-';
    const noRekening = data.norek || '-';
    const namaPenerima = data.nama || '-';
    document.getElementById('struk-bank-tujuan').innerText = bankTujuan;
    document.getElementById('struk-no-rekening').innerText = noRekening;
    document.getElementById('struk-nama-penerima').innerText = namaPenerima;
    const catatan = String(data.catatan || '').trim();
    const catatanContainer = document.getElementById('struk-catatan-container');
    const catatanStruk = document.getElementById('struk-catatan');
    if (catatanStruk) catatanStruk.innerText = catatan;
    if (catatanContainer) {
        catatanContainer.classList.toggle('hidden', !catatan);
    }
    
    // [NEW] Isi rincian biaya
    document.getElementById('struk-nominal').innerText = 'Rp ' + Number(data.nominal || 0).toLocaleString('id-ID');
    document.getElementById('struk-admin').innerText = 'Rp ' + Number(data.admin || 0).toLocaleString('id-ID');
    document.getElementById('struk-total').innerText = 'Rp ' + Number(data.total || 0).toLocaleString('id-ID');
    
    // [MODIFIKASI] Tambahkan ID Transaksi dengan tombol copy
    document.getElementById('struk-id-container').innerHTML = `
        <div class="payment-receipt__row">
            <span class="text-gray-500 font-medium">ID Transaksi</span>
            <span class="payment-receipt__colon" aria-hidden="true">:</span>
            <span id="struk-id" data-editable="true" class="font-bold text-gray-800">${data.id || '-'}</span>
        </div>
    `;

    // Siapkan tombol aksi
    const actionsContainer = document.getElementById('struk-actions');
    actionsContainer.innerHTML = `
        <button onclick="downloadStruk('${data.id}')" class="w-full py-3 bg-gray-200 text-gray-800 font-bold text-xs rounded-xl active:scale-95 transition-all flex items-center justify-center gap-2">
            <i class="fas fa-download"></i> Download
        </button>
        <button onclick="shareStruk('${data.id}')" class="w-full py-3 bg-green-500 text-white font-black text-xs rounded-xl shadow-md active:scale-95 transition-all flex items-center justify-center gap-2">
            <i class="fab fa-whatsapp"></i> Bagikan
        </button>
        <button onclick="printStrukTransfer58mm()" class="col-span-2 w-full py-2.5 bg-slate-900 text-white font-black text-xs rounded-xl active:scale-95 transition-all">
            <i class="fas fa-print mr-1"></i> Cetak Struk Thermal 58mm
        </button>
        <button onclick="tutupModalStruk()" class="col-span-2 w-full py-2 bg-transparent text-gray-500 font-bold text-xs rounded-xl active:scale-95 transition-all">
            Tutup
        </button>
    `;

    // Tampilkan modal dengan animasi
    modal.classList.remove('hidden');
    setTimeout(() => {
        modal.classList.remove('opacity-0');
        modal.querySelector('div').classList.remove('scale-95');
    }, 10);
}
/**
 * [NEW] Fungsi jembatan untuk menampilkan struk dari data riwayat
 */
function tampilkanStrukDariRiwayat(item, status) {
    // [STANDALONE] Fungsi ini sekarang menjadi jembatan ke `tampilkanStruk` di file ini.
    const edits = JSON.parse(localStorage.getItem('nk_transfer_receipt_edits') || '{}')[item.id] || {};
    tampilkanStruk({
        id: edits.id || item.id,
        bank: edits.bank || item.bank,
        norek: edits.norek || item.norek,
        nama: edits.nama || item.nama,
        nominal: Number(edits.nominal ?? item.nominal) || 0,
        admin: Number(edits.admin ?? item.admin) || 0,
        total: Number(edits.total ?? (item.nominal + item.admin)) || 0,
        tanggal: edits.tanggal || [item.tanggal, item.waktu].filter(Boolean).join(' - '),
        catatan: edits.catatan ?? item.catatan ?? '',
        status: status // Kirim status ke fungsi utama
    });
}

/**
 * [NEW] Menutup modal struk dan mengaktifkan kembali tombol proses
 */
function tutupModalStruk() {
    // [STANDALONE] Kembalikan fungsi tutup modal struk.
    const modal = document.getElementById('struk-modal');
    if (modal) {
        modal.classList.add('opacity-0');
        modal.querySelector('div').classList.add('scale-95');
        setTimeout(() => modal.classList.add('hidden'), 300);
    }

    // Aktifkan kembali tombol proses utama
    const btnTransfer = document.getElementById('btn-proses-transfer') || document.querySelector('button[onclick="prosesTransfer()"]');
    if (btnTransfer) {
        btnTransfer.disabled = false;
        btnTransfer.innerHTML = `KIRIM DATA TRANSFER KE ADMIN`;
        btnTransfer.style.opacity = "1";
        btnTransfer.style.cursor = "pointer";
    }
}

/**
 * [NEW] Mengubah HTML struk menjadi gambar dan mengunduhnya
 */
async function downloadStruk(ref) {
    // [STANDALONE] Kembalikan fungsi download struk.
    const strukElement = document.getElementById('struk-content');
    const originalBg = strukElement.style.backgroundColor;
    strukElement.style.backgroundColor = 'white'; // Pastikan background putih

    try {
        const canvas = await html2canvas(strukElement, { scale: 3 }); // Tingkatkan skala untuk kualitas lebih baik
        const link = document.createElement('a');
        link.download = `struk-transfer-${ref}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    } catch (error) {
        console.error('Gagal membuat gambar struk:', error);
        alert('Gagal mengunduh struk.');
    } finally {
        strukElement.style.backgroundColor = originalBg; // Kembalikan background
    }
}

/**
 * [NEW] Membagikan gambar struk ke aplikasi lain (terutama WhatsApp)
 */
async function shareStruk(ref) {
    // [STANDALONE] Kembalikan fungsi share struk.
    const strukElement = document.getElementById('struk-content');
    const originalBg = strukElement.style.backgroundColor;
    strukElement.style.backgroundColor = 'white';

    try {
        const canvas = await html2canvas(strukElement, { scale: 2 });
        canvas.toBlob(async (blob) => {
            const file = new File([blob], `struk-transfer-${ref}.png`, { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                await navigator.share({
                    files: [file],
                    title: `Bukti Transfer ${ref}`,
                    text: `Berikut adalah bukti transfer untuk no. ref ${ref}.`
                });
            } else {
                alert('Browser Anda tidak mendukung fitur berbagi file. Silakan download struk terlebih dahulu.');
            }
        }, 'image/png');
    } catch (error) {
        console.error('Gagal berbagi struk:', error);
        alert('Gagal membagikan struk.');
    } finally {
        strukElement.style.backgroundColor = originalBg;
    }
}

let printerTransferCharacteristic = null;

async function printStrukTransfer58mm() {
    const data = dataStrukTransferAktif();
    if (!data) return;

    if (navigator.bluetooth) {
        try {
            if (!printerTransferCharacteristic) {
                const device = await navigator.bluetooth.requestDevice({
                    acceptAllDevices: true,
                    optionalServices: [
                        '0000ffe0-0000-1000-8000-00805f9b34fb',
                        '0000ff00-0000-1000-8000-00805f9b34fb',
                        '000018f0-0000-1000-8000-00805f9b34fb'
                    ]
                });
                const server = await device.gatt.connect();
                for (const service of await server.getPrimaryServices()) {
                    const characteristic = (await service.getCharacteristics()).find(item =>
                        item.properties.write || item.properties.writeWithoutResponse
                    );
                    if (characteristic) {
                        printerTransferCharacteristic = characteristic;
                        break;
                    }
                }
            }
            if (!printerTransferCharacteristic) throw new Error('Characteristic printer tidak ditemukan.');
            const esc = '\x1B';
            const bagianWaktu = pisahkanTanggalWaktuTransfer(data.tanggal);
            const tanggalCetak = bagianWaktu.tanggal;
            const waktuCetak = bagianWaktu.waktu;
            const lines = [
    `${esc}@`,
    `${esc}a\x01`,
    `${esc}E\x01`,
    'NK JAYA CELL',
    `${esc}E\x00`,
    'BUKTI TRANSFER BANK',
    'Banjar Pasar ,  Desa Melaya  ,  Jembrana, BALI',
    `${esc}a\x00`,
    '--------------------------------',

    ...barisThermalTransfer('ID Transaksi', data.id),
                ...barisThermalTransfer('Tanggal', tanggalCetak),
                ...barisThermalTransfer('Waktu', waktuCetak),
    ...barisThermalTransfer('Status', data.status),
    '--------------------------------',
    'DATA PENERIMA',
    ...barisThermalTransfer('Bank Tujuan', data.bank),
    ...barisThermalTransfer('No. Rekening', data.norek),
    ...barisThermalTransfer('Nama', data.nama),
    ...(data.catatan ? barisThermalTransfer('Catatan', data.catatan) : []),

    '--------------------------------',
    ...barisThermalTransfer('Nominal Transfer', formatRupiahTransfer(data.nominal)),
    ...barisThermalTransfer('Biaya Admin', formatRupiahTransfer(data.admin)),
    '--------------------------------',
    ...barisThermalTransfer('Total', formatRupiahTransfer(data.total)),
   
    `${esc}a\x01`,
'Simpan resi  ini  sebagai bukti transaksi yang sah.',
    `${esc}a\x00`,
    '',
    '\n'
].join('\n');
            await kirimDataPrinterTransfer(new TextEncoder().encode(lines));
            return;
        } catch (error) {
            printerTransferCharacteristic = null;
            console.warn('Bluetooth printer tidak digunakan:', error.message);
        }
    }

    printStrukTransferBrowser(data);
}

function pisahkanTanggalWaktuTransfer(value) {
    const teksTanggal = String(value || '-').replace(/\s*\n\s*/g, ' ').trim();
    const waktuMatch = teksTanggal.match(/\b\d{1,2}[.:]\d{2}(?::\d{2})?\s*(?:WIB|WITA|WIT)?\b/i);
    if (!waktuMatch) {
        return {
            tanggal: teksTanggal.split(/\s+-\s+|,\s*/, 1)[0].trim() || '-',
            waktu: '-'
        };
    }

    return {
        tanggal: teksTanggal.slice(0, waktuMatch.index).replace(/[,-]\s*$/, '').trim() || '-',
        waktu: waktuMatch[0].replace(/\./g, ':')
    };
}

function dataStrukTransferAktif() {
    const teks = id => document.getElementById(id)?.innerText.trim() || '-';
    const idTransaksi = teks('struk-id');
    const statusSheet = ambilStatusTransferBerdasarkanId(idTransaksi);
    return {
        id: idTransaksi,
        bank: teks('struk-bank-tujuan'),
        norek: teks('struk-no-rekening'),
        nama: teks('struk-nama-penerima'),
        catatan: document.getElementById('struk-catatan-container')?.classList.contains('hidden')
            ? ''
            : document.getElementById('struk-catatan')?.innerText.trim() || '',
        tanggal: [teks('struk-tanggal'), teks('struk-waktu')].filter(value => value !== '-').join(' ') || '-',
        nominal: teks('struk-nominal'),
        admin: teks('struk-admin'),
        total: teks('struk-total'),
        status: statusSheet || normalisasiStatusTransfer(document.getElementById('struk-status-judul')?.innerText)
    };
}

function normalisasiStatusTransfer(value) {
    const status = String(value || '').trim().toUpperCase();
    if (status.includes('REFUND') || status.includes('PENGEMBALIAN')) return 'REFUND';
    if (status.includes('LUNAS') || status.includes('SUKSES')) return 'SUKSES';
    if (status.includes('GAGAL') || status.includes('FAILED')) return 'GAGAL';
    return 'PROSES';
}

function ambilStatusTransferBerdasarkanId(idTransaksi) {
    const idNormal = normalisasiIdTransfer(idTransaksi);
    if (!idNormal) return '';

    const barisTransaksi = databaseArsip.find(cols =>
        normalisasiIdTransfer(cols[0]) === idNormal
    );
    return barisTransaksi ? normalisasiStatusTransfer(barisTransaksi[9]) : '';
}

function formatRupiahTransfer(value) {
    const angka = Number(String(value || '').replace(/[^0-9]/g, '')) || 0;
    return 'Rp ' + angka.toLocaleString('id-ID');
}

function barisThermalTransfer(label, value) {
    const lebarBaris = 32;
    const lebarLabel = 16;
    const labelRapi = String(label).padEnd(lebarLabel, ' ');
    const teks = String(value || '-');
    const hasil = [];
    const lebarNilai = lebarBaris - lebarLabel - 2;
    for (let posisi = 0; posisi < teks.length || !hasil.length; posisi += lebarNilai) {
        const bagian = teks.slice(posisi, posisi + lebarNilai) || '-';
        const awalan = posisi ? ' '.repeat(lebarLabel + 2) : `${labelRapi}: `;
        hasil.push(posisi ? awalan + bagian : awalan + bagian.padEnd(lebarNilai, ' '));
        if (!bagian) break;
    }
    return hasil;
}

async function kirimDataPrinterTransfer(data) {
    for (let posisi = 0; posisi < data.length; posisi += 180) {
        const potongan = data.slice(posisi, posisi + 180);
        if (printerTransferCharacteristic.properties.writeWithoutResponse) {
            await printerTransferCharacteristic.writeValueWithoutResponse(potongan);
        } else {
            await printerTransferCharacteristic.writeValue(potongan);
        }
    }
}

function printStrukTransferBrowser(data) {
    const isiStruk = document.getElementById('struk-content');
    if (!isiStruk) return;
    const salinanStruk = isiStruk.cloneNode(true);
    salinanStruk.querySelectorAll('img').forEach(gambar => gambar.remove());
    salinanStruk.querySelectorAll('[contenteditable="true"]').forEach(field => {
        field.removeAttribute('contenteditable');
        field.classList.remove('rounded', 'bg-amber-50', 'outline-none', 'px-1');
    });
    const jendelaPrint = window.open('', '_blank', 'width=420,height=760');
    if (!jendelaPrint) {
        alert('Pop-up print diblokir browser. Izinkan pop-up lalu coba lagi.');
        return;
    }
    jendelaPrint.document.write(`<!doctype html><html lang="id"><head><base href="${window.location.href}"><meta charset="utf-8"><title>Struk Transfer</title><style>
        @page{size:58mm auto;margin:0}*{box-sizing:border-box}body{width:58mm;margin:0;padding:3mm;background:#fff;color:#111;font-family:Arial,sans-serif;font-size:11px}#struk-content{width:100%;padding:0;background:#fff}button{display:none!important}.hidden{display:none!important}.text-center{text-align:center}.flex{display:flex}.justify-between{justify-content:space-between}.text-right{text-align:right}.font-black,.font-bold{font-weight:700}.text-gray-500,.text-gray-400{color:#666}.text-gray-800,.text-gray-900{color:#111}.border-t,.border-t-2{border-top:1px dashed #888;margin-top:8px;padding-top:8px}.border-t-2{border-top:2px solid #333}.space-y-2>*+*{margin-top:5px}.space-y-2\.5>*+*{margin-top:6px}.space-y-3>*+*{margin-top:7px}.pt-1{padding-top:4px}.pt-3{padding-top:8px}.pb-4{padding-bottom:8px}.mt-1{margin-top:4px}.mt-2{margin-top:6px}.mb-4{margin-bottom:8px}.p-6,.p-4{padding:0}.text-xs{font-size:11px}.text-3xl{font-size:18px}.leading-relaxed{line-height:1.35}.tracking-tight,.tracking-widest{letter-spacing:normal}@media print{body{padding:3mm}}
    </style><style>
        .payment-receipt__row,.payment-receipt__total{display:grid;grid-template-columns:minmax(0,.9fr) 4px minmax(0,1.1fr);column-gap:4px;align-items:start}
        .payment-receipt__row>:last-child:not(.payment-receipt__colon),.payment-receipt__total>:last-child:not(.payment-receipt__colon){min-width:0;text-align:left;overflow-wrap:anywhere}
        .payment-receipt__colon{font-weight:700}
        .payment-receipt__account{font-family:monospace}
        #struk-catatan-container.hidden{display:none!important}
    </style></head><body>${salinanStruk.outerHTML}</body></html>`);
    jendelaPrint.document.close();
    jendelaPrint.focus();
    setTimeout(() => { jendelaPrint.print(); jendelaPrint.close(); }, 300);
}

/**
 * [BARU] Fungsi untuk menyalin teks ke clipboard
 */
function copyToClipboard(button, text) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
        const icon = button.querySelector('i');
        const originalIconClass = icon.className;
        icon.className = 'fas fa-check text-green-500';
        button.disabled = true;
        setTimeout(() => {
            icon.className = originalIconClass;
            button.disabled = false;
        }, 1500);
    }).catch(err => {
        console.error('Gagal menyalin teks: ', err);
        alert('Gagal menyalin ID Transaksi.');
    });
}

/**
 * Fungsi Rekam Data Transaksi ke Google Sheets
 */
async function simpanKeSpreadsheet(idTransaksi, namaFinalDariForm, catatanPesanPenerima, identitasPengirim = null) {
    const bankEl = document.getElementById('bank-tujuan');
    const norekEl = document.getElementById('no-rekening');
    const nominalEl = document.getElementById('nominal-transfer');
 
    const bank = bankEl ? bankEl.value : "";
    const norekMentah = norekEl ? norekEl.value : "";
    const nominalRaw = nominalEl ? nominalEl.value.replace(/\./g, '') : "0";
    const catatan = String(catatanPesanPenerima || '').trim();

    const norekBersih = norekMentah.replace(/\s+/g, ''); 
    const nominal = bulatkanNominalTransfer(parseInt(nominalRaw) || 0);
    const admin = hitungAdminSpesifik();
    const totalBayar = nominal + admin;
    
    // Gunakan nama final yang dilempar dari fungsi pemroses utama
    const namaPemilik = namaFinalDariForm || "PELANGGAN BARU";

    if (!bank || norekBersih.length < 5 || nominal < minimalNominalTransfer(bank)) return;

    // [FIX] Gunakan FormData untuk mengirim data ke e.parameter di Apps Script
    const formData = new FormData();
    // [SINKRONISASI] Kirim ID Transaksi yang sudah dibuat di web
    formData.append('id_transaksi', idTransaksi);
    formData.append('tanggal', new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' }));
    formData.append('kategori', 'KIRIM UANG'); // Sesuai dengan e.parameter.kategori
    formData.append('bank', bank); // Sesuai dengan e.parameter.bank
    formData.append('rekening', norekBersih); // Sesuai dengan e.parameter.rekening
    formData.append('nama_pemilik', namaPemilik); // Sesuai dengan e.parameter.nama_pemilik
    formData.append('nominal', nominal); // Sesuai dengan e.parameter.nominal
    formData.append('admin', admin); // Sesuai dengan e.parameter.admin
    formData.append('total', totalBayar); // Sesuai dengan e.parameter.total
    formData.append('catatan', catatan);
    if (nominal >= BATAS_KYC_TRANSFER && identitasPengirim) {
        formData.append('nama_pengirim', identitasPengirim.nama);
        formData.append('nik_pengirim', identitasPengirim.nik);
        formData.append('hp_pengirim', identitasPengirim.hp);
        formData.append('tujuan_transaksi', identitasPengirim.tujuan);
    }

    try {
        // [FIX] Hapus 'mode: no-cors' agar bisa menerima respons dari Apps Script
        const response = await fetch(SCRIPT_URL, { // [REFACTOR] Langsung gunakan SCRIPT_URL dari config.js
            method: 'POST',
            body: formData
        });

        const responseText = (await response.text()).trim();
        let result = responseText;
        try {
            result = JSON.parse(responseText);
        } catch {
            // Apps Script returns plain text for server-side errors.
        }

        if (result && result.status === "sukses") {
            console.log(`✅ Berhasil terekam di Google Sheets dengan ID: ${result.id_transaksi}`);
            return result.id_transaksi;
        } else {
            const message = result && typeof result === 'object'
                ? result.message || result.error || JSON.stringify(result)
                : result || "Respons tidak valid";
            throw new Error(message || 'Server tidak mengonfirmasi penyimpanan transaksi.');
        }
    } catch (error) {
        console.error("❌ Gagal ke Google Sheets (Error Fetch):", error);
        throw error;
    }
}

/**
 * Mengisi ulang form dari data riwayat untuk transaksi baru
 */
function gunakanLagiDariRiwayat(bank, norek, nama) {
    const elBank = document.getElementById('bank-tujuan'); // Ini adalah elemen <select> asli
    const elNorek = document.getElementById('no-rekening');
    const elNominal = document.getElementById('nominal-transfer');

    // [FIX] Gunakan API dari Tom-Select untuk mengatur nilai, bukan .value biasa.
    // Tom-Select menempelkan dirinya pada elemen select asli.
    if (elBank && elBank.tomselect) {
        elBank.tomselect.setValue(bank);
    }

    if (elNorek) {
        elNorek.value = norek;
        cekNamaPemilikRekening(norek.replace(/\s+/g, '')); // [FIX] Kirim nomor rekening yang sudah bersih dari spasi
    }
    if (elNominal) elNominal.focus(); // Fokus ke input nominal

    // Gulir ke atas halaman
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // [FIX] Tutup modal riwayat setelah data diisi ulang
    tutupModalRiwayat();
}

async function bukaModalRiwayat() {
    // [STANDALONE] Kembalikan logika buka modal riwayat.
    const modal = document.getElementById('history-modal');
    if (!modal) return;

    if (!modal.classList.contains('hidden')) {
        tutupModalRiwayat();
        return;
    }
    const searchInput = document.getElementById('transfer-history-search-input');
    if (searchInput) searchInput.value = '';

    const loadingEl = document.getElementById('daftar-riwayat');
    if (loadingEl) loadingEl.innerHTML = `<div class="text-center py-10 text-gray-400 italic text-xs"><i class="fas fa-spinner animate-spin mr-2"></i> Memperbarui status...</div>`;

    modal.classList.remove('hidden');
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            modal.classList.remove('opacity-0');
            modal.querySelector(':scope > div').classList.remove('translate-y-full');
        });
    });

    // Selalu ambil data status terbaru dari spreadsheet setiap kali modal dibuka
    try {
        // Gunakan sheet Transfer yang berisi status transaksi di kolom J.
        const resArsip = await fetch(SHEET_TRANSFER_URL);
        if (!resArsip.ok) throw new Error(`Sheet status tidak dapat diakses (${resArsip.status})`);
        const textArsip = await resArsip.text();
        const rowsArsip = textArsip.split(/\r?\n/);
        databaseArsipHeaders = rowsArsip[0] ? parseCSVRow(rowsArsip[0]).map(value => value.replace(/^"|"$/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '')) : [];
        databaseArsip = rowsArsip.slice(1).map(row => {
            if (!row.trim()) return null;
            return parseCSVRow(row);
        }).filter(Boolean);
    } catch (e) {
        console.error("Gagal mengambil status terbaru:", e);
    }

    renderRiwayatUI(); // Render ulang dengan data status yang sudah diperbarui
}

function tutupModalRiwayat() {
    // [STANDALONE] Kembalikan logika tutup modal riwayat.
    const modal = document.getElementById('history-modal');
    if (!modal) return;
    modal.classList.add('opacity-0');
    modal.querySelector(':scope > div').classList.add('translate-y-full');
    setTimeout(() => modal.classList.add('hidden'), 300);
}

document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const historyModal = document.getElementById('history-modal');
    if (historyModal && !historyModal.classList.contains('hidden')) {
        tutupModalRiwayat();
    }
});

/**
 * [NEW] FUNGSI SLIDER BANNER (KHUSUS UNTUK INDEX2.HTML)
 * Dipindahkan dari script.js agar halaman transfer mandiri.
 */
function setupBannerSlider() {
    const slider = document.getElementById('banner-slider');
    const dotsContainer = document.getElementById('banner-dots');
    if (!slider || !dotsContainer) return;

    const slides = Array.from(slider.children).filter(el => el.classList.contains('w-full'));
    const totalSlides = slides.length;
    if (totalSlides === 0) return;
    let currentSlide = 0;

    dotsContainer.innerHTML = '';
    for (let i = 0; i < totalSlides; i++) {
        const dot = document.createElement('button');
        dot.classList.add('w-2', 'h-2', 'rounded-full', 'transition-all', 'duration-300');
        dot.classList.add(i === 0 ? 'bg-white' : 'bg-white/50');
        dot.addEventListener('click', () => goToSlide(i));
        dotsContainer.appendChild(dot);
    }

    const dots = dotsContainer.children;

    function goToSlide(slideIndex) {
        currentSlide = slideIndex;
        slider.style.transform = `translateX(-${currentSlide * 100}%)`;
        for (let i = 0; i < totalSlides; i++) {
            dots[i].classList.toggle('bg-white', i === currentSlide);
            dots[i].classList.toggle('bg-white/50', i !== currentSlide);
        }
    }

    function nextSlide() {
        goToSlide((currentSlide + 1) % totalSlides);
    }

    setInterval(nextSlide, 3000);
}

/**
 * Inisialisasi utama saat seluruh komponen halaman siap
 */
// [OPTIMASI] Ganti 'load' dengan 'DOMContentLoaded' agar pengambilan data bank
// dimulai lebih awal tanpa harus menunggu semua gambar banner selesai dimuat.
document.addEventListener('DOMContentLoaded', () => {
    const elBank = document.getElementById('bank-tujuan');
    const elNorek = document.getElementById('no-rekening');
    const elNominal = document.getElementById('nominal-transfer');

    if (elNorek) {
        elNorek.addEventListener('input', function() {
            let cleanVal = this.value.replace(/[^0-9]/g, '');
            this.value = formatSpasiRekening(cleanVal);
            cekNamaPemilikRekening(this.value);
        });
    }

    if (elNominal) {
        elNominal.setAttribute('type', 'text');
        elNominal.setAttribute('inputmode', 'numeric');
        
        elNominal.addEventListener('input', function() {
            this.value = formatRibuan(this.value);
            hitungTotal();
        });

        elNominal.addEventListener('blur', function() {
            const nominal = parseInt(this.value.replace(/\./g, ''), 10) || 0;
            this.value = formatRibuan(bulatkanNominalTransfer(nominal).toString());
            hitungTotal();
        });
    }

    const elNikPengirim = document.getElementById('nikPengirim');
    if (elNikPengirim) {
        elNikPengirim.addEventListener('input', function() {
            this.value = this.value.replace(/\D/g, '').slice(0, 16);
            tampilkanStatusNIK();
        });
    }
    sinkronkanKycTransfer(0);

    const elCatatan = document.getElementById('catatan-transfer');
    if (elCatatan) {
        elCatatan.addEventListener('input', hitungTotal);
    }

    // Tambahkan baris ini di dalam window.addEventListener('load') pada transfer.js Anda
    const inputNamaBaru = document.getElementById('nama-pelanggan-baru');
    if (inputNamaBaru) {
        inputNamaBaru.addEventListener('input', () => {
        const norekValue = document.getElementById('no-rekening')?.value || "";
        cekNamaPemilikRekening(norekValue);
        });
    }

    // Jalankan banner slider khusus untuk halaman transfer (index2.html)
    setupBannerSlider();
    perbaruiBadgeRiwayatTransfer();
    setInterval(perbaruiBadgeRiwayatTransfer, 1000);

    // [FIX] Panggil fetch data setelah semua elemen DOM siap
    // Ini memastikan semua data (bank, status) diambil dari awal.
    if (elBank) {
        fetchTarifAdminBank();
    }
});

/**
 * ==========================================
 * FITUR INPUT SUARA (SPEECH RECOGNITION)
 * ==========================================
 */

/**
 * Fungsi Utama untuk Mengaktifkan Perekam Suara (Mic)
 * @param {string} tipe - 'norek' atau 'nominal'
 */
function mulaiInputSuara(tipe) {
    // Cek apakah browser mendukung Web Speech API
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
        alert("Fitur input suara tidak didukung di browser ini. Silakan gunakan Google Chrome atau Safari terbaru.");
        return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = 'id-ID'; // Setel ke Bahasa Indonesia
    recognition.interimResults = false; // Hanya mengambil hasil akhir setelah selesai bicara
    recognition.maxAlternatives = 1;

    const micIcon = document.getElementById(`mic-icon-${tipe}`);
    
    // Beri efek visual/animasi saat mikrofon sedang aktif merekam
    if (micIcon) {
        micIcon.classList.remove('text-gray-400');
        micIcon.classList.add('text-red-500', 'animate-pulse');
    }

    // Mulai mendengarkan suara
    recognition.start();

    // Event ketika suara berhasil dikenali dan diubah menjadi teks
    recognition.onresult = function(event) {
        let hasilSuara = event.results[0][0].transcript.toLowerCase().trim();
        console.log(`[Voice Input] Hasil Suara (${tipe}): "${hasilSuara}"`);

        if (tipe === 'norek') {
            const elNorek = document.getElementById('no-rekening');
            // Ambil hanya karakter angka saja dari suara
            let angkaNorek = hasilSuara.replace(/\D/g, '');
            if (elNorek && angkaNorek) {
                elNorek.value = formatSpasiRekening(angkaNorek);
                // Trigger fungsi bawaan NK Jaya Cell untuk cek nama di spreadsheet
                cekNamaPemilikRekening(elNorek.value);
            }
        } 
        else if (tipe === 'nominal') {
            const elNominal = document.getElementById('nominal-transfer');
            if (elNominal) {
                // Konversi teks ucapan bahasa Indonesia menjadi angka matematika mentah
                let angkaNominal = parsingTeksKeAngka(hasilSuara);
                
                if (angkaNominal > 0) {
                    // Format angka mentah menjadi berpemisah titik (ribuan)
                    elNominal.value = formatRibuan(bulatkanNominalTransfer(angkaNominal).toString());
                    // Trigger fungsi bawaan NK Jaya Cell untuk kalkulasi total + admin
                    hitungTotal();
                } else {
                    alert(`Gagal memproses nominal. Suara terdeteksi: "${hasilSuara}". Harap ucapkan dengan jelas (Contoh: "Dua puluh lima juta ratus ribu").`);
                }
            }
        }
    };

    // Event jika terjadi error (misal: izin mic ditolak atau mic tidak mendeteksi suara)
    recognition.onerror = function(event) {
        console.error("Speech Recognition Error:", event.error);
        if (event.error === 'not-allowed') {
            alert("Akses mikrofon ditolak. Silakan izinkan mikrofon pada pengaturan browser Anda.");
        } else {
            alert("Gagal mengenali suara, silakan coba lagi dengan suara lebih jelas.");
        }
    };

    // Event ketika proses perekaman selesai (baik sukses maupun error)
    recognition.onend = function() {
        // Kembalikan tampilan ikon mic ke kondisi semula
        if (micIcon) {
            micIcon.classList.remove('text-red-500', 'animate-pulse');
            micIcon.classList.add('text-gray-400');
        }
    };
}

/**
 * Mesin Penerjemah Teks Ucapan ke Angka Matematika (Nominal Rupiah)
 * Mendukung pembacaan: ratusan, ribuan, jutaan, hingga puluhan juta rupiah.
 * @param {string} teks - Kalimat hasil tangkapan microphone
 * @returns {number} Hasil konversi berupa angka murni
 */
function parsingTeksKeAngka(teks) {
    // Jalur pintas: Jika Google langsung menerjemahkan suara menjadi angka digital tulisan (misal: "50000" atau "2.500.000")
    let langsungAngka = teks.replace(/\./g, '').replace(/[^0-9]/g, '');
    if (langsungAngka.length > 0 && !isNaN(langsungAngka) && teks.indexOf('juta') === -1 && teks.indexOf('ribu') === -1) {
        return parseInt(langsungAngka);
    }

    // Kamus dasar angka Bahasa Indonesia
    const kamusAngka = {
        'se': 1, 'satu': 1, 'dua': 2, 'tiga': 3, 'empat': 4, 'lima': 5,
        'enam': 6, 'tujuh': 7, 'delapan': 8, 'sembilan': 9, 'sepuluh': 10,
        'sebelas': 11
    };

    let total = 0;
    let tempJuta = 0;
    let tempRibu = 0;
    let tempRatus = 0;
    let bilanganSaatIni = 0;

    // Pecah teks suara menjadi potongan kata per kata
    const kataKata = teks.replace(/-/g, ' ').split(/\s+/);

    for (let i = 0; i < kataKata.length; i++) {
        let kata = kataKata[i];

        // 1. Ambil nilai dasar angka dari kamus
        if (kamusAngka[kata] !== undefined) {
            bilanganSaatIni = kamusAngka[kata];
        } else if (kata.match(/^\d+$/)) {
            bilanganSaatIni = parseInt(kata);
        }
        // Kondisi khusus awalan "se" (seratus, seribu)
        else if (kata.startsWith('se') && kata !== 'sembilan' && kata !== 'sepuluh' && kata !== 'sebelas') {
            bilanganSaatIni = 1;
            let sisaKata = kata.substring(2);
            if (sisaKata === 'ratus') { tempRatus = 100; bilanganSaatIni = 0; continue; }
            if (sisaKata === 'ribu') { tempRibu = 1000; bilanganSaatIni = 0; continue; }
        }

        // 2. Kalkulasi berdasarkan pengali satuan (puluh, belas, ratus, ribu, juta)
        if (kata === 'belas') {
            bilanganSaatIni += 10;
        } 
        else if (kata === 'puluh') {
            bilanganSaatIni *= 10;
        } 
        else if (kata === 'ratus') {
            if (bilanganSaatIni === 0) bilanganSaatIni = 1; 
            tempRatus = bilanganSaatIni * 100;
            bilanganSaatIni = 0;
        } 
        else if (kata === 'ribu') {
            if (bilanganSaatIni === 0 && tempRatus === 0) bilanganSaatIni = 1;
            tempRibu = (tempRatus + bilanganSaatIni) * 1000;
            tempRatus = 0;
            bilanganSaatIni = 0;
        } 
        else if (kata === 'juta') {
            if (bilanganSaatIni === 0 && tempRatus === 0 && tempRibu === 0) bilanganSaatIni = 1;
            // Kunci utama: kumpulkan seluruh nilai sementara sebelum dikalikan satu juta
            tempJuta = (tempRibu + tempRatus + bilanganSaatIni) * 1000000;
            tempRibu = 0;
            tempRatus = 0;
            bilanganSaatIni = 0;
        }
    }

    // Gabungkan sisa angka di barisan belakang kalimat jika ada
    total = tempJuta + tempRibu + tempRatus + bilanganSaatIni;
    return total;
}

// FUNGSI SLIDER BANNER (KHUSUS UNTUK INDEX2.HTML)
function setupBannerSlider() {
    const slider = document.getElementById('banner-slider');
    const dotsContainer = document.getElementById('banner-dots');
    if (!slider || !dotsContainer) return; // Jika tidak ada slider di halaman ini, hentikan

    const slides = Array.from(slider.children).filter(el => el.classList.contains('w-full'));
    const totalSlides = slides.length;
    if (totalSlides === 0) return;
    let currentSlide = 0;

    // Buat dots navigasi
    dotsContainer.innerHTML = ''; // Kosongkan dulu jika ada
    for (let i = 0; i < totalSlides; i++) {
        const dot = document.createElement('button');
        dot.classList.add('w-2', 'h-2', 'rounded-full', 'transition-all', 'duration-300');
        dot.classList.add(i === 0 ? 'bg-white' : 'bg-white/50');
        dot.addEventListener('click', () => {
            goToSlide(i);
        });
        dotsContainer.appendChild(dot);
    }

    const dots = dotsContainer.children;

    function goToSlide(slideIndex) {
        currentSlide = slideIndex;
        slider.style.transform = `translateX(-${currentSlide * 100}%)`;
        
        // Update active dot
        for (let i = 0; i < totalSlides; i++) {
            dots[i].classList.toggle('bg-white', i === currentSlide);
            dots[i].classList.toggle('bg-white/50', i !== currentSlide);
        }
    }

    function nextSlide() {
        goToSlide((currentSlide + 1) % totalSlides);
    }

    setInterval(nextSlide, 3000); // Ganti slide setiap 3 detik
}
