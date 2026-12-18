// config.js
const WA_ADMIN = "6285847909692";
// [REFACTOR] Ganti nama SHEET_CSV_URL menjadi SHEET_PRODUK_URL agar lebih jelas tujuannya.
const SHEET_PRODUK_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQsIlTEnkky4oMCaFZWr7WaL5FVGkGsEgyOUPPxKUlELUVHDCa3XNUxhOsEwTqRKm3WIMz_Sv7q45C7/pub?gid=0&single=true&output=csv";
const ADMIN_BANK_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQsIlTEnkky4oMCaFZWr7WaL5FVGkGsEgyOUPPxKUlELUVHDCa3XNUxhOsEwTqRKm3WIMz_Sv7q45C7/pub?gid=1584396032&single=true&output=csv"; 
const SHEET_REKENING_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQsIlTEnkky4oMCaFZWr7WaL5FVGkGsEgyOUPPxKUlELUVHDCa3XNUxhOsEwTqRKm3WIMz_Sv7q45C7/pub?gid=1939084256&single=true&output=csv";
// [BARU] Tambahkan URL untuk mengambil status dari sheet "Transfer" (Kolom J).
const SHEET_TRANSFER_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQsIlTEnkky4oMCaFZWr7WaL5FVGkGsEgyOUPPxKUlELUVHDCa3XNUxhOsEwTqRKm3WIMz_Sv7q45C7/pub?gid=53248706&single=true&output=csv";
// URL untuk mengambil status dari sheet "ARSIP" (Kolom G).
const SHEET_ARSIP_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQsIlTEnkky4oMCaFZWr7WaL5FVGkGsEgyOUPPxKUlELUVHDCa3XNUxhOsEwTqRKm3WIMz_Sv7q45C7/pub?gid=702573697&single=true&output=csv";
const SHEET_NAMA_PLN_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vQsIlTEnkky4oMCaFZWr7WaL5FVGkGsEgyOUPPxKUlELUVHDCa3XNUxhOsEwTqRKm3WIMz_Sv7q45C7/pub?gid=1486727624&single=true&output=csv";
const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbyiac2XvZXwZHMXFra0YvCYYJqbhG1zCAAf0eM4wnFgNDERNRLGTriwI0CBTB99jNPr/exec";

function buatIdTransaksiUnik(prefix) {
    const timestamp = Date.now().toString(36).toUpperCase();
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const randomId = typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
        ? Array.from(crypto.getRandomValues(new Uint8Array(10)), value => alphabet[value % alphabet.length]).join('')
        : Array.from({ length: 10 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
    return `${prefix}${timestamp}${randomId}`;
}