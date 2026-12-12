const ADMIN_STORAGE_KEY = 'nkjc_admin_local_edits_v1';
const ADMIN_SESSION_KEY = 'nkjc_admin_session_v1';
const ADMIN_PRINTER_URL = 'https://aryasukadanas.github.io/nkjayacell/admin-printer.html';
const TOKEN_EDIT_STORAGE_KEY = 'nk_token_receipt_edits';
const TRANSACTION_PAGE_SIZE = 10;
const statusNormalize = value => String(value || '').trim().toUpperCase();
const normalizeHeader = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const elements = {
    authGate: document.getElementById('auth-gate'),
    authTitle: document.getElementById('auth-title'),
    authDescription: document.getElementById('auth-description'),
    authForm: document.getElementById('auth-form'),
    authUsername: document.getElementById('auth-username'),
    authPassword: document.getElementById('auth-password'),
    authButton: document.getElementById('auth-button'),
    authButtonLabel: document.getElementById('auth-button-label'),
    authMessage: document.getElementById('auth-message'),
    app: document.getElementById('admin-app'),
    rows: document.getElementById('transaction-rows'),
    dataState: document.getElementById('data-state'),
    emptyState: document.getElementById('empty-state'),
    reportRangeLabel: document.getElementById('report-range-label'),
    dialog: document.getElementById('edit-dialog'),
    editForm: document.getElementById('edit-form'),
    editFields: document.getElementById('edit-fields'),
    tokenEditDialog: document.getElementById('token-edit-dialog'),
    tokenEditForm: document.getElementById('token-edit-form'),
    tokenEditFields: document.getElementById('token-edit-fields')
};

let transactions = [];
let activeEdit = null;
let activeTokenEdit = null;
let transferAppSettings = [];
let transferAppSettingsDraft = [];
let siteAccessSettings = null;
let transactionFilterCriteria = { idSearch: '', contactSearch: '', from: null, to: null };
let visibleTransactionCount = TRANSACTION_PAGE_SIZE;
let transactionsByKey = new Map();
let reportRange = { from: startOfDay(new Date()), to: endOfDay(new Date()) };
let plnCustomerLookup = { byId: {} };
const selectedAdminTransactions = new Set();

function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (character === '"') {
            if (quoted && text[index + 1] === '"') {
                field += '"';
                index += 1;
            } else {
                quoted = !quoted;
            }
        } else if (character === ',' && !quoted) {
            row.push(field.trim());
            field = '';
        } else if ((character === '\n' || character === '\r') && !quoted) {
            if (character === '\r' && text[index + 1] === '\n') index += 1;
            row.push(field.trim());
            if (row.some(value => value !== '')) rows.push(row);
            row = [];
            field = '';
        } else {
            field += character;
        }
    }
    row.push(field.trim());
    if (row.some(value => value !== '')) rows.push(row);
    return rows;
}

function uniqueFields(headers, values) {
    const used = new Set();
    return headers.map((header, index) => {
        const label = header.trim() || `Kolom ${index + 1}`;
        let key = normalizeHeader(label) || `FIELD${index}`;
        if (used.has(key)) key = `${key}_${index}`;
        used.add(key);
        return { label, key, value: String(values[index] ?? '') };
    });
}

function readOverrides() {
    try { return JSON.parse(localStorage.getItem(ADMIN_STORAGE_KEY) || '{}'); }
    catch { return {}; }
}

function applyOverrides(fields, override) {
    if (!override || typeof override !== 'object') return fields;
    return fields.map(field => Object.prototype.hasOwnProperty.call(override, field.key)
        && !['STATUS', 'STATUSTRANSAKSI'].includes(normalizeHeader(field.label))
        ? { ...field, value: String(override[field.key]) }
        : field);
}

const MODAL_ALIASES = ['MODAL', 'HARGA MODAL', 'MODAL PRODUK', 'HARGA POKOK', 'HPP'];
const NUMERIC_FIELD_NAMES = ['TRANSFER', 'NOMINAL', 'NOMINAL TRANSFER', 'BIAYA', 'BIAYA ADMIN', 'ADMIN', 'JUMLAH', 'TOTAL', 'TOTAL TRANSFER', 'TOTAL BAYAR', 'HARGA', 'HARGA ASLI', ...MODAL_ALIASES];

function getField(record, aliases) {
    for (const alias of aliases) {
        const name = normalizeHeader(alias);
        const field = record.fields.find(item => normalizeHeader(item.label) === name);
        if (field) return field.value;
    }
    return '';
}

function makeTransaction(source, index, fields, originalId) {
    const stableId = normalizeHeader(originalId) || `ROW${index}`;
    const key = `${source}:${stableId}`;
    const overrides = readOverrides()[key];
    const hasModal = fields.some(field => MODAL_ALIASES.includes(normalizeHeader(field.label)));
    const hasStatus = fields.some(field => ['STATUS', 'STATUSTRANSAKSI'].includes(normalizeHeader(field.label)));
    const fieldsWithDefaults = [
        ...fields,
        ...(!hasModal ? [{ label: 'Modal', key: 'MODAL', value: '' }] : []),
        ...(!hasStatus ? [{ label: 'Status', key: 'STATUS', value: 'PROSES' }] : [])
    ];
    const editedFields = applyOverrides(fieldsWithDefaults, overrides);
    const record = { source, key, fields: editedFields };
    record.id = getField(record, ['ID TRANSAKSI', 'ID TRX', 'ID']);
    record.dateText = getField(record, ['TANGGAL', 'WAKTU', 'DATE']);
    record.date = parseSheetDate(record.dateText);
    record.status = getField(record, ['STATUS', 'STATUS TRANSAKSI']);
    record.application = getField(record, ['APLIKASI PENGIRIM', 'APLIKASI KIRIM']);
    if (source === 'ARSIP') {
        record.contact = getField(record, ['NOMOR', 'NOMOR HP', 'TARGET', 'ID PLN', 'IDPEL']);
        record.product = getField(record, ['PRODUK', 'NAMA PRODUK', 'KETERANGAN']);
        record.customer = getField(record, ['NAMA', 'NAMA PELANGGAN', 'PELANGGAN', 'PENERIMA']);
    } else {
        record.contact = getField(record, ['NOMOR REKENING', 'NO REKENING', 'REKENING']);
        record.product = getField(record, ['PRODUK/BANK', 'BANK', 'BANK TUJUAN', 'KATEGORI']);
        record.customer = getField(record, ['NAMA', 'NAMA PEMILIK', 'PELANGGAN']);
    }
    Object.assign(record, calculateFinancials(record));
    return record;
}

async function fetchPlnCustomerLookup() {
    const csv = await callAdminApi('getAdminSheetCsv', getAdminSession(), 'PLN');
    const rows = parseCsv(csv);
    const headerIndex = rows.findIndex(row => {
        const headers = row.map(normalizeHeader);
        return headers.includes('IDPLN') && headers.includes('NAMA');
    });
    if (headerIndex < 0) throw new Error('Header data pelanggan PLN tidak ditemukan.');
    const headers = rows[headerIndex].map(normalizeHeader);
    const findColumn = aliases => aliases.map(normalizeHeader).map(alias => headers.indexOf(alias)).find(index => index >= 0);
    const idIndex = findColumn(['ID PLN', 'IDPEL', 'NOMOR METER', 'NOMOR']);
    const nameIndex = findColumn(['NAMA', 'NAMA PELANGGAN', 'PELANGGAN']);
    const tariffIndex = findColumn(['TARIF/DAYA', 'TARIF DAYA', 'DAYA']);
    const powerIndex = findColumn(['JUMLAH DAYA', 'JUMLAH DAYA TERBARU', 'DAYA TERISI']);
    const nominalIndexes = headers.map((header, index) => ({ index, nominal: header.replace(/[^0-9]/g, '') }))
        .filter(item => tariffIndex !== undefined && item.index > tariffIndex && item.nominal);
    const lookup = { byId: {} };
    rows.slice(headerIndex + 1).forEach(row => {
        const id = String(row[idIndex] || '').replace(/\D/g, '');
        if (!id) return;
        const customer = lookup.byId[id] || { nominalPower: {} };
        if (nameIndex !== undefined && row[nameIndex] && !customer.name) customer.name = row[nameIndex];
        if (tariffIndex !== undefined && row[tariffIndex]) customer.tariff = row[tariffIndex];
        if (powerIndex !== undefined && row[powerIndex]) customer.power = row[powerIndex];
        nominalIndexes.forEach(({ index, nominal }) => {
            if (row[index]) customer.nominalPower[nominal] = row[index];
        });
        lookup.byId[id] = customer;
    });
    return lookup;
}

function findRelatedArchive(record, archives) {
    const id = normalizeHeader(record.id);
    const byId = id && archives.find(item => normalizeHeader(item.id) === id);
    if (byId) return byId;
    const target = String(record.contact || '').replace(/\D/g, '');
    return target && archives.find(item => String(item.contact || '').replace(/\D/g, '') === target) || record;
}

function readTokenReceiptEdits() {
    try { return JSON.parse(localStorage.getItem(TOKEN_EDIT_STORAGE_KEY) || '{}'); }
    catch { return {}; }
}

function buildTokenReceiptData(record, archives) {
    const linked = findRelatedArchive(record, archives);
    const aliases = names => getField(linked, names);
    const target = String(record.contact || '').replace(/\D/g, '');
    const customer = plnCustomerLookup.byId[target] || {};
    const edits = readTokenReceiptEdits()[record.id] || {};
    const orderNominal = aliases(['NOMINAL TOKEN', 'JUMLAH NOMINAL', 'NOMINAL'])
        || String(record.product || '').match(/(?:RP\.?\s*)?([\d.]+)/i)?.[1]
        || String(record.amount || '');
    const nominalKey = String(orderNominal).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    const linkedPower = getField(linked, ['JUMLAH DAYA', 'DAYA TERISI', 'DAYA']);
    const tariff = customer.tariff || aliases(['TARIF/DAYA', 'TARIF DAYA']) || '-';
    const token = {
        idTrx: edits.idTrx || record.id || '-',
        idPln: edits.idPln || record.contact || aliases(['ID PLN', 'IDPEL', 'NOMOR METER', 'NOMOR']) || '-',
        produk: edits.produk || (orderNominal ? `TOKEN PLN - ${formatMoney(parseAmount(orderNominal))}` : 'TOKEN PLN'),
        nama: edits.nama || aliases(['NAMA', 'NAMA PELANGGAN', 'PELANGGAN']) || customer.name || '-',
        tarifDaya: edits.tarifDaya || tariff,
        jumlahDaya: edits.jumlahDaya || customer.nominalPower?.[nominalKey] || linkedPower || customer.power || '-',
        harga: edits.harga || aliases(['TOTAL TRANSFER', 'TOTAL BAYAR', 'TRANSFER', 'JUMLAH', 'HARGA', 'HARGA ASLI']) || String(record.amount || '-'),
        serial: edits.serial || aliases(['SERIAL NUMBER', 'NOMOR TOKEN', 'ANGKA TOKEN', 'TOKEN', 'SN']) || '-'
    };
    const productText = `${record.product} ${aliases(['PRODUK', 'NAMA PRODUK', 'KETERANGAN'])}`.toUpperCase();
    return { token, isToken: productText.includes('TOKEN') || productText.includes('PLN') };
}

function calculateFinancials(record) {
    const transferNominalText = getField(record, ['TRANSFER', 'NOMINAL', 'NOMINAL TRANSFER', 'TOTAL TRANSFER']).trim();
    const transferAmount = parseAmount(transferNominalText);
    const transferFee = parseAmount(getField(record, ['BIAYA', 'BIAYA ADMIN', 'ADMIN']));
    const total = record.source === 'TRANSFER'
        ? parseAmount(getField(record, ['JUMLAH'])) || transferAmount + transferFee
        : parseAmount(getField(record, ['TOTAL TRANSFER', 'TOTAL BAYAR', 'TRANSFER', 'JUMLAH', 'HARGA', 'HARGA ASLI']));
    const modalText = getField(record, MODAL_ALIASES).trim();
    const fallbackProfit = record.source === 'TRANSFER'
        ? transferFee
        : parseAmount(getField(record, ['TOTAL TRANSFER'])) - parseAmount(getField(record, ['HARGA ASLI']));
    const application = transferAppSettings.find(item => normalizeHeader(item.name) === normalizeHeader(record.application));
    const profit = record.source === 'TRANSFER' && record.application
        ? total - (transferAmount + (application ? Number(application.fee) : 0))
        : (modalText ? total - parseAmount(modalText) : fallbackProfit);
    return { amount: total, profit, transferNominal: transferNominalText ? transferAmount : null };
}

function parseAmount(value) {
    const text = String(value ?? '').trim();
    const negative = /^\s*-/.test(text);
    const digits = text.replace(/[^0-9]/g, '');
    const amount = Number(digits) || 0;
    return negative ? -amount : amount;
}

function parseSheetDate(value) {
    const text = String(value || '').replace(/^'+/, '').trim();
    if (!text) return null;
    const localDate = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ ,T]+(\d{1,2})[.:](\d{2})(?:[.:](\d{2}))?)?/);
    if (localDate) {
        const [, day, month, year, hour = '0', minute = '0', second = '0'] = localDate;
        const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
        return Number.isNaN(date.getTime()) ? null : date;
    }
    const date = new Date(text.replace(/\s+WITA$/i, ''));
    return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function endOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function formatMoney(value) {
    return `Rp ${Math.round(value || 0).toLocaleString('id-ID')}`;
}

function formatDate(value) {
    const date = value instanceof Date ? value : parseSheetDate(value);
    return date ? date.toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : (value || '-');
}

function localDateKey(date) {
    if (!date) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

async function fetchSheet(source) {
    const csv = await callAdminApi('getAdminSheetCsv', getAdminSession(), source);
    const data = parseCsv(csv);
    if (!data.length) return [];
    const headers = data[0];
    return data.slice(1).map((values, index) => {
        const fields = uniqueFields(headers, values);
        const originalId = fields.find(field => ['IDTRANSAKSI', 'IDTRX', 'ID'].includes(normalizeHeader(field.label)))?.value || '';
        return makeTransaction(source, index, fields, originalId);
    });
}

async function loadTransactions() {
    const state = document.getElementById('data-state');
    state.hidden = false;
    state.classList.remove('is-error');
    state.textContent = 'Menghubungkan ke Google Sheets...';
    try {
        const applicationSettings = await callAdminApi('getAdminTransferAppSettings', getAdminSession());
        if (!Array.isArray(applicationSettings)) throw new Error('Daftar aplikasi pengirim dari server tidak valid.');
        transferAppSettings = applicationSettings;
        const [arsip, transfer, plnLookup] = await Promise.all([
            fetchSheet('ARSIP'),
            fetchSheet('TRANSFER'),
            fetchPlnCustomerLookup().catch(error => {
                console.warn('Data nama/daya PLN tidak dapat dimuat:', error);
                return { byId: {} };
            })
        ]);
        plnCustomerLookup = plnLookup;
        transactions = [...arsip, ...transfer];
        transactionsByKey = new Map(transactions.map(record => [record.key, record]));
        transactions.filter(record => record.source === 'ARSIP').forEach(record => {
            const receipt = buildTokenReceiptData(record, arsip);
            record.isToken = receipt.isToken;
            record.tokenReceipt = receipt.token;
        });
        transactions.sort((first, second) => (second.date?.getTime() || 0) - (first.date?.getTime() || 0));
        document.getElementById('last-sync').textContent = `Diperbarui ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} · ${transactions.length} baris dimuat`;
        state.hidden = true;
        renderAll();
    } catch (error) {
        console.error('Gagal memuat data admin:', error);
        state.textContent = `Data gagal dimuat. Periksa koneksi atau akses spreadsheet: ${error.message}`;
        state.classList.add('is-error');
    }
}

function renderSiteAccessSettings(settings) {
    const state = document.getElementById('site-access-state');
    const toggle = document.getElementById('site-access-toggle');
    const message = document.getElementById('site-access-message-input');
    const saveButton = document.getElementById('site-access-save-message');

    state.textContent = settings.enabled ? 'Akses web aktif' : 'Akses web ditutup';
    state.classList.toggle('is-off', !settings.enabled);
    toggle.textContent = settings.enabled ? 'OFF · Tutup akses' : 'ON · Buka akses';
    toggle.classList.toggle('is-on', settings.enabled);
    toggle.classList.toggle('is-off', !settings.enabled);
    toggle.setAttribute('aria-pressed', String(settings.enabled));
    toggle.disabled = false;
    message.value = settings.message;
    message.disabled = false;
    saveButton.disabled = false;
}

async function loadSiteAccessSettings() {
    const state = document.getElementById('site-access-state');
    const toggle = document.getElementById('site-access-toggle');
    const message = document.getElementById('site-access-message-input');
    const saveButton = document.getElementById('site-access-save-message');
    state.textContent = 'Memuat status akses...';
    toggle.disabled = true;
    message.disabled = true;
    saveButton.disabled = true;

    try {
        const settings = await callAdminApi('getAdminSiteAccessSettings', getAdminSession());
        if (!settings || typeof settings.enabled !== 'boolean' || typeof settings.message !== 'string') {
            throw new Error('Server mengembalikan pengaturan akses web yang tidak valid.');
        }
        siteAccessSettings = settings;
        renderSiteAccessSettings(settings);
        const feedback = document.getElementById('site-access-feedback');
        feedback.textContent = '';
        feedback.classList.remove('is-error');
    } catch (error) {
        console.error('Gagal memuat pengaturan akses web:', error);
        state.textContent = 'Status akses gagal dimuat.';
        state.classList.add('is-off');
        document.getElementById('site-access-feedback').textContent = error.message;
        document.getElementById('site-access-feedback').classList.add('is-error');
    }
}

async function simpanPengaturanAksesWeb(enabled, message) {
    const toggle = document.getElementById('site-access-toggle');
    const messageInput = document.getElementById('site-access-message-input');
    const saveButton = document.getElementById('site-access-save-message');
    const feedback = document.getElementById('site-access-feedback');
    toggle.disabled = true;
    messageInput.disabled = true;
    saveButton.disabled = true;
    feedback.classList.remove('is-error');
    feedback.textContent = 'Menyimpan pengaturan akses...';

    try {
        const settings = await callAdminApi('saveAdminSiteAccessSettings', getAdminSession(), enabled, message);
        if (!settings || typeof settings.enabled !== 'boolean' || typeof settings.message !== 'string') {
            throw new Error('Server mengembalikan pengaturan akses web yang tidak valid.');
        }
        siteAccessSettings = settings;
        renderSiteAccessSettings(settings);
        feedback.textContent = settings.enabled ? 'Akses web berhasil dibuka.' : 'Akses web berhasil ditutup.';
    } catch (error) {
        console.error('Gagal menyimpan pengaturan akses web:', error);
        feedback.textContent = error.message;
        feedback.classList.add('is-error');
        if (siteAccessSettings) renderSiteAccessSettings(siteAccessSettings);
    }
}

function isBetween(date, from, to) {
    if (!date) return false;
    return date >= from && date <= to;
}

function readTransactionFilterCriteria() {
    const fromValue = document.getElementById('filter-from').value;
    const toValue = document.getElementById('filter-to').value;
    return {
        idSearch: document.getElementById('filter-id').value.trim().toLowerCase(),
        contactSearch: document.getElementById('filter-contact').value.replace(/\s/g, '').toLowerCase(),
        from: fromValue ? startOfDay(new Date(`${fromValue}T00:00:00`)) : null,
        to: toValue ? endOfDay(new Date(`${toValue}T00:00:00`)) : null
    };
}

function getTransactionFilterCriteria() {
    return transactionFilterCriteria;
}

function applyTransactionFilters() {
    transactionFilterCriteria = readTransactionFilterCriteria();
    renderFirstTransactionPage();
}

function initializeTransactionDateFilters() {
    const today = localDateKey(new Date());
    document.getElementById('filter-from').value = today;
    document.getElementById('filter-to').value = today;
    transactionFilterCriteria = readTransactionFilterCriteria();
}

function matchesTransactionFilters(record, criteria) {
    if (criteria.idSearch && !String(record.id).toLowerCase().includes(criteria.idSearch)) return false;
    if (criteria.contactSearch && !String(record.contact).replace(/\s/g, '').toLowerCase().includes(criteria.contactSearch)) return false;
    if (criteria.from && (!record.date || record.date < criteria.from)) return false;
    if (criteria.to && (!record.date || record.date > criteria.to)) return false;
    return true;
}

function getFilteredTransactions() {
    const criteria = getTransactionFilterCriteria();
    return transactions.filter(record => matchesTransactionFilters(record, criteria));
}

function renderFirstTransactionPage() {
    visibleTransactionCount = TRANSACTION_PAGE_SIZE;
    renderRows();
}

function getReportTransactions() {
    return transactions.filter(record => isBetween(record.date, reportRange.from, reportRange.to));
}

function getReportStatusTotals(records) {
    const totals = {
        success: { label: 'SUKSES', count: 0, profit: 0, amount: 0 },
        process: { label: 'PROSES', count: 0, profit: 0, amount: 0 },
        failed: { label: 'GAGAL', count: 0, profit: 0, amount: 0 },
        refund: { label: 'REFUND', count: 0, profit: 0, amount: 0 }
    };
    records.forEach(record => {
        const className = statusClass(record.status);
        const key = className === 'success' ? 'success' : className === 'failed' ? 'failed' : className === 'refund' ? 'refund' : 'process';
        totals[key].count += 1;
        if (isFinanciallyCounted(record)) {
            totals[key].profit += record.profit;
            totals[key].amount += record.amount;
        }
    });
    return Object.values(totals);
}

function safeExcelValue(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const text = String(value ?? '');
    return /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
}

function buildTransactionExportRows(records) {
    const fieldMap = new Map();
    records.forEach(record => record.fields.forEach(field => {
        if (!fieldMap.has(field.key)) fieldMap.set(field.key, field.label);
    }));
    const fields = [...fieldMap.entries()];
    const headers = [
        'Tanggal Browser', 'ID TRX', 'Sumber', 'Status Browser', 'Nomor / Rekening',
        'Produk / Bank', 'Nama', 'Jumlah Bayar Browser', 'Keuntungan Browser', 'Modal Browser',
        ...fields.map(([, label]) => label),
        'ID PLN Struk', 'Produk Token Struk', 'Nama PLN Struk', 'Tarif / Daya Struk',
        'Jumlah Daya Struk', 'Harga Struk', 'Serial Token Struk'
    ];
    const rows = [headers];
    records.forEach(record => {
        const values = new Map(record.fields.map(field => [field.key, field.value]));
        const token = record.tokenReceipt || {};
        const row = [
            formatDate(record.date || record.dateText), record.id, record.source, record.status,
            record.contact, record.product, record.customer, record.amount, record.profit,
            getField(record, MODAL_ALIASES),
            ...fields.map(([key]) => normalizeHeader(key) === 'JUMLAH' ? record.amount : (values.get(key) ?? '')),
            token.idPln || '', token.produk || '', token.nama || '', token.tarifDaya || '',
            token.jumlahDaya || '', token.harga || '', token.serial || ''
        ];
        rows.push(row.map(safeExcelValue));
    });
    return rows;
}

function createWorksheet(workbook, name, rows, filterTable = false) {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    const columnCount = Math.max(1, ...rows.map(row => row.length));
    sheet['!cols'] = Array.from({ length: columnCount }, (_, index) => ({ wch: index === 0 ? 26 : index < 8 ? 20 : 18 }));
    if (filterTable && rows.length > 1) {
        sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: columnCount - 1 } }) };
    }
    workbook.Sheets[name] = sheet;
    workbook.SheetNames.push(name);
}

function getReportFilename() {
    const from = localDateKey(reportRange.from);
    const to = localDateKey(reportRange.to);
    return `laporan_transaksi_${from}_sampai_${to}.xlsx`;
}

function exportExcelWorkbook() {
    if (!window.XLSX) {
        window.alert('Pustaka Excel belum termuat. Periksa koneksi internet lalu muat ulang halaman.');
        return;
    }
    const periodRecords = getReportTransactions();
    const filteredRecords = getFilteredTransactions();
    if (!periodRecords.length && !filteredRecords.length) {
        window.alert('Tidak ada transaksi untuk diunduh pada periode atau filter terpilih.');
        return;
    }
    const statusTotals = getReportStatusTotals(periodRecords);
    const financialRecords = periodRecords.filter(isFinanciallyCounted);
    const totalProfit = financialRecords.reduce((sum, record) => sum + record.profit, 0);
    const totalAmount = financialRecords.reduce((sum, record) => sum + record.amount, 0);
    const workbook = XLSX.utils.book_new();
    createWorksheet(workbook, 'Laporan', [
        ['LAPORAN TRANSAKSI & KEUNTUNGAN'],
        ['Periode mulai', localDateKey(reportRange.from)],
        ['Periode sampai', localDateKey(reportRange.to)],
        ['Data sumber', 'Data yang dimuat di browser, termasuk edit lokal'],
        ['Jumlah transaksi', periodRecords.length],
        ['Total keuntungan', totalProfit],
        ['Total jumlah bayar', totalAmount],
        ['Jumlah hasil filter tabel', filteredRecords.length],
        ['Waktu ekspor', new Date().toLocaleString('id-ID')]
    ]);
    createWorksheet(workbook, 'Per Status', [
        ['Status', 'Jumlah transaksi', 'Keuntungan', 'Jumlah bayar'],
        ...statusTotals.map(item => [item.label, item.count, item.profit, item.amount])
    ], true);
    createWorksheet(workbook, 'Data Periode', buildTransactionExportRows(periodRecords), true);
    createWorksheet(workbook, 'Hasil Filter', buildTransactionExportRows(filteredRecords), true);
    XLSX.writeFile(workbook, getReportFilename(), { compression: true });
}

function statusClass(status) {
    const normalized = statusNormalize(status);
    if (normalized.includes('REFUND') || normalized.includes('PENGEMBALIAN')) return 'refund';
    if (normalized.includes('SUKSES') || normalized.includes('LUNAS') || normalized.includes('BERHASIL')) return 'success';
    if (normalized.includes('GAGAL') || normalized.includes('FAILED')) return 'failed';
    return 'pending';
}

function isFinanciallyCounted(record) {
    return statusClass(record.status) !== 'failed';
}

function normalizedAdminStatus(status) {
    const className = statusClass(status);
    if (className === 'refund') return 'REFUND';
    if (className === 'success') return 'SUKSES';
    if (className === 'failed') return 'GAGAL';
    return 'PROSES';
}

function updateSelectedTransactionsSummary() {
    const criteria = getTransactionFilterCriteria();
    let selectedCount = 0;
    let total = 0;
    selectedAdminTransactions.forEach(key => {
        const record = transactionsByKey.get(key);
        if (!record || !matchesTransactionFilters(record, criteria)) return;
        selectedCount += 1;
        total += Number(record.amount) || 0;
    });

    document.getElementById('selected-count').textContent = selectedCount.toLocaleString('id-ID');
    document.getElementById('selected-total').textContent = formatMoney(total);
    const paymentArea = document.getElementById('selected-payment-area');
    const paidAmountInput = document.getElementById('selected-paid-amount');
    const changeLabel = document.getElementById('selected-change-label');
    const changeAmount = document.getElementById('selected-change');
    paymentArea.hidden = selectedCount === 0 || total <= 0;
    if (selectedCount === 0) paidAmountInput.value = '';
    const paidAmountText = paidAmountInput.value.trim();
    if (!paidAmountText || paymentArea.hidden) {
        changeLabel.textContent = 'Kembalian';
        changeAmount.textContent = 'Masukkan jumlah bayar';
        changeAmount.classList.remove('is-short');
    } else {
        const difference = parseAmount(paidAmountText) - total;
        changeLabel.textContent = difference < 0 ? 'Kurang bayar' : 'Kembalian';
        changeAmount.textContent = formatMoney(Math.abs(difference));
        changeAmount.classList.toggle('is-short', difference < 0);
    }

    const selectAll = document.getElementById('select-all-transactions');
    if (selectAll) {
        const visibleCheckboxes = [...elements.rows.querySelectorAll('input[data-action="select"]')];
        const visibleSelectedCount = visibleCheckboxes.filter(checkbox => checkbox.checked).length;
        selectAll.checked = visibleCheckboxes.length > 0 && visibleSelectedCount === visibleCheckboxes.length;
        selectAll.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < visibleCheckboxes.length;
    }
}

function renderTransferApplicationControl(record) {
    if (record.source !== 'TRANSFER') return '-';
    const hasConfiguredApplication = transferAppSettings.some(item => normalizeHeader(item.name) === normalizeHeader(record.application));
    const currentOption = record.application && !hasConfiguredApplication
        ? `<option value="${escapeHtml(record.application)}" selected>${escapeHtml(record.application)} (tidak diatur)</option>`
        : '';
    const options = transferAppSettings.map(application => `<option value="${escapeHtml(application.name)}"${normalizeHeader(record.application) === normalizeHeader(application.name) ? ' selected' : ''}>${escapeHtml(application.name)}</option>`).join('');
    return `<select class="application-select" data-action="application" data-key="${escapeHtml(record.key)}" aria-label="Pilih aplikasi pengirim untuk ${escapeHtml(record.id || '')}"><option value="">Pilih aplikasi</option>${currentOption}${options}</select>`;
}

function renderTransactionRow(record) {
    const override = readOverrides()[record.key];
    const edited = Boolean(override && Object.keys(override).some(key => {
        const field = record.fields.find(item => item.key === key);
        return field && !['STATUS', 'STATUSTRANSAKSI'].includes(normalizeHeader(field.label));
    }));
    const detail = record.customer ? `${record.product || '-'} · ${record.customer}` : (record.product || '-');
    const note = getField(record, ['CATATAN PESAN PENERIMA', 'CATATAN', 'PESAN PENERIMA']);
    const status = statusClass(record.status);
    const statusValue = normalizedAdminStatus(record.status);
    const statusField = record.fields.find(field => ['STATUS', 'STATUSTRANSAKSI'].includes(normalizeHeader(field.label)));
    const failureDescription = getField(record, ['KETERANGAN GAGAL', 'ALASAN GAGAL']);
    const selected = selectedAdminTransactions.has(record.key);
    return `<tr class="${selected ? 'is-selected' : ''}">
        <td>${escapeHtml(formatDate(record.date || record.dateText))}</td>
        <td><div class="copy-cell"><input type="checkbox" class="transaction-checkbox" data-action="select" data-key="${escapeHtml(record.key)}" aria-label="Pilih transaksi ${escapeHtml(record.id || '')}" ${selected ? 'checked' : ''}><span class="mono">${escapeHtml(record.id || '-')}</span><button class="icon-button copy-button" type="button" data-action="copy" data-copy="${escapeHtml(record.id || '')}" title="Salin ID TRX" aria-label="Salin ID TRX"><i class="far fa-copy"></i></button></div></td>
        <td><div class="cell-title" title="${escapeHtml(detail)}">${escapeHtml(detail)}</div>${edited ? '<span class="local-badge">LOKAL</span>' : ''}</td>
        <td><div class="copy-cell"><span class="mono">${escapeHtml(record.contact || '-')}</span><button class="icon-button copy-button" type="button" data-action="copy" data-copy="${escapeHtml(record.contact || '')}" title="Salin nomor" aria-label="Salin nomor"><i class="far fa-copy"></i></button></div></td>
        <td><div class="copy-cell"><div class="cell-title" title="${escapeHtml(note)}">${escapeHtml(note || '-')}</div>${note ? `<button class="icon-button copy-button" type="button" data-action="copy" data-copy="${escapeHtml(note)}" title="Salin catatan" aria-label="Salin catatan"><i class="far fa-copy"></i></button>` : ''}</div></td>
        <td>${record.source === 'TRANSFER' && record.transferNominal !== null ? `<div class="copy-cell"><span class="mono">${escapeHtml(formatMoney(record.transferNominal))}</span><button class="icon-button copy-button" type="button" data-action="copy" data-copy="${record.transferNominal}" title="Salin nominal transfer" aria-label="Salin nominal transfer"><i class="far fa-copy"></i></button></div>` : '-'}</td>
        <td>${renderTransferApplicationControl(record)}</td>
        <td class="mono">${escapeHtml(formatMoney(record.profit))}</td>
        <td class="mono">${escapeHtml(formatMoney(record.amount))}</td>
        <td><div class="status-control">
            <select class="status-select ${status}" data-action="status" data-key="${escapeHtml(record.key)}" data-field="${escapeHtml(statusField.key)}" aria-label="Ubah status ${escapeHtml(record.id || '')}">
                ${['PROSES', 'SUKSES', 'GAGAL', 'REFUND'].map(option => `<option value="${option}"${statusValue === option ? ' selected' : ''}>${option}</option>`).join('')}
            </select>
            <div class="failed-reason-control" data-failure-control ${statusValue === 'GAGAL' ? '' : 'hidden'}>
                <textarea data-action="failure-description" maxlength="500" placeholder="Jelaskan alasan transaksi gagal..." aria-label="Keterangan transaksi gagal">${escapeHtml(failureDescription)}</textarea>
                <button class="button button-small failed-reason-save" type="button" data-action="save-failure-description" data-key="${escapeHtml(record.key)}">Simpan status</button>
            </div>
        </div></td>
        <td><div class="row-actions"><button class="icon-button" type="button" data-action="edit" data-key="${escapeHtml(record.key)}" title="Edit transaksi dan catatan" aria-label="Edit transaksi dan catatan"><i class="fas fa-pen"></i></button>${record.isToken ? `<button class="icon-button" type="button" data-action="edit-token" data-key="${escapeHtml(record.key)}" title="Edit data struk token" aria-label="Edit data struk token"><i class="fas fa-bolt"></i></button>` : ''}<button class="icon-button print-button" type="button" data-action="print" data-key="${escapeHtml(record.key)}" title="Cetak struk thermal 58 mm" aria-label="Cetak struk thermal"><i class="fas fa-print"></i></button></div></td>
    </tr>`;
}

function updateLoadMoreControl(total, visible) {
    const control = document.getElementById('load-more-control');
    const button = document.getElementById('load-more-transactions');
    const remaining = total - visible;
    control.hidden = remaining <= 0;
    document.getElementById('visible-transactions-count').textContent = `Menampilkan ${visible} dari ${total} transaksi`;
    button.textContent = `Tampilkan ${Math.min(TRANSACTION_PAGE_SIZE, remaining)} transaksi berikutnya`;
}

function renderRows() {
    const filtered = getFilteredTransactions();
    const visible = filtered.slice(0, visibleTransactionCount);
    const financialRecords = filtered.filter(isFinanciallyCounted);
    document.getElementById('result-count').textContent = `${filtered.length.toLocaleString('id-ID')} transaksi`;
    document.getElementById('filter-profit-total').textContent = formatMoney(financialRecords.reduce((sum, record) => sum + (Number(record.profit) || 0), 0));
    document.getElementById('filter-sales-total').textContent = formatMoney(financialRecords.reduce((sum, record) => sum + (Number(record.amount) || 0), 0));
    elements.rows.innerHTML = visible.map(renderTransactionRow).join('');
    updateLoadMoreControl(filtered.length, visible.length);
    elements.emptyState.hidden = filtered.length > 0;
    updateSelectedTransactionsSummary();
}

function loadMoreTransactions() {
    const filtered = getFilteredTransactions();
    const start = elements.rows.children.length;
    const next = filtered.slice(start, start + TRANSACTION_PAGE_SIZE);
    if (!next.length) return;
    elements.rows.insertAdjacentHTML('beforeend', next.map(renderTransactionRow).join(''));
    visibleTransactionCount = start + next.length;
    updateLoadMoreControl(filtered.length, visibleTransactionCount);
    updateSelectedTransactionsSummary();
}

async function saveTransactionStatus(record, select, failureDescription = '', saveButton = null) {
    const status = select.value;
    const keteranganGagal = failureDescription.trim();
    const statusChangedAt = status === 'SUKSES' ? formatDeviceLocalDateTime(new Date()) : '';
    select.disabled = true;
    if (saveButton) saveButton.disabled = true;
    try {
        await callAdminApi('updateAdminTransactionStatus', getAdminSession(), record.source, record.id, status, statusChangedAt, keteranganGagal);
        await loadTransactions();
    } catch (error) {
        console.error('Gagal memperbarui status transaksi di Google Sheets:', error);
        window.alert(`Status tidak berhasil diperbarui di Google Sheets: ${error.message}`);
        select.disabled = false;
        renderRows();
    }
}

async function saveTransactionApplication(record, select) {
    select.disabled = true;
    try {
        await callAdminApi('updateAdminTransactionApplication', getAdminSession(), record.source, record.id, select.value);
        await loadTransactions();
    } catch (error) {
        console.error('Gagal menyimpan aplikasi pengirim di Google Sheets:', error);
        window.alert(`Aplikasi pengirim tidak berhasil disimpan di Google Sheets: ${error.message}`);
        select.disabled = false;
        renderRows();
    }
}

function renderTransferAppSettingsEditor() {
    const list = document.getElementById('transfer-app-settings-list');
    list.innerHTML = transferAppSettingsDraft.map((application, index) => `
        <div class="transfer-app-setting-row">
            <label class="edit-field"><span>Nama aplikasi</span><input class="transfer-app-name" type="text" maxlength="50" value="${escapeHtml(application.name)}" data-index="${index}" required></label>
            <label class="edit-field"><span>Biaya flat (Rp)</span><input class="transfer-app-fee" type="number" min="0" max="1000000000" step="1" value="${escapeHtml(application.fee)}" data-index="${index}" required></label>
            <button class="button button-outline remove-transfer-app-button" type="button" data-index="${index}" aria-label="Hapus ${escapeHtml(application.name || 'aplikasi')}">Hapus</button>
        </div>`).join('');
}

function openTransferAppSettings() {
    transferAppSettingsDraft = transferAppSettings.map(application => ({ ...application }));
    document.getElementById('transfer-app-settings-message').textContent = '';
    renderTransferAppSettingsEditor();
    document.getElementById('transfer-app-settings-dialog').showModal();
}

async function saveTransferAppSettings(event) {
    event.preventDefault();
    const message = document.getElementById('transfer-app-settings-message');
    const applications = [...document.querySelectorAll('.transfer-app-setting-row')].map(row => ({
        name: row.querySelector('.transfer-app-name').value.trim(),
        fee: Number(row.querySelector('.transfer-app-fee').value)
    }));
    const seenNames = new Set();
    for (const application of applications) {
        const normalizedName = normalizeHeader(application.name);
        if (!normalizedName || application.name.length > 50) {
            message.textContent = 'Isi nama setiap aplikasi (maksimal 50 karakter).';
            return;
        }
        if (seenNames.has(normalizedName)) {
            message.textContent = `Nama aplikasi "${application.name}" tidak boleh duplikat.`;
            return;
        }
        if (!Number.isSafeInteger(application.fee) || application.fee < 0 || application.fee > 1000000000) {
            message.textContent = `Biaya "${application.name}" harus berupa angka bulat dari Rp0 sampai Rp1.000.000.000.`;
            return;
        }
        seenNames.add(normalizedName);
    }

    const saveButton = document.getElementById('save-transfer-app-settings');
    saveButton.disabled = true;
    message.textContent = 'Menyimpan pengaturan...';
    try {
        const savedApplications = await callAdminApi('saveAdminTransferAppSettings', getAdminSession(), applications);
        if (!Array.isArray(savedApplications)) throw new Error('Server tidak mengembalikan pengaturan aplikasi yang valid.');
        transferAppSettings = savedApplications;
        transactions.forEach(record => Object.assign(record, calculateFinancials(record)));
        document.getElementById('transfer-app-settings-dialog').close();
        renderAll();
    } catch (error) {
        console.error('Gagal menyimpan pengaturan aplikasi:', error);
        message.textContent = `Pengaturan tidak berhasil disimpan: ${error.message}`;
    } finally {
        saveButton.disabled = false;
    }
}

function formatDeviceLocalDateTime(date) {
    const pad = value => String(value).padStart(2, '0');
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${getDeviceTimeZoneLabel(date)}`;
}

function getDeviceTimeZoneLabel(date) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const indonesiaTimeZones = {
        'Asia/Jakarta': 'WIB',
        'Asia/Pontianak': 'WIB',
        'Asia/Makassar': 'WITA',
        'Asia/Ujung_Pandang': 'WITA',
        'Asia/Jayapura': 'WIT'
    };
    if (indonesiaTimeZones[timeZone]) return indonesiaTimeZones[timeZone];
    const timeZonePart = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
        .formatToParts(date)
        .find(part => part.type === 'timeZoneName');
    if (timeZonePart?.value) return timeZonePart.value;

    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const absoluteOffset = Math.abs(offset);
    return `UTC${sign}${String(Math.floor(absoluteOffset / 60)).padStart(2, '0')}:${String(absoluteOffset % 60).padStart(2, '0')}`;
}

function renderReport() {
    const reportRows = transactions.filter(record => isBetween(record.date, reportRange.from, reportRange.to));
    const financialRows = reportRows.filter(isFinanciallyCounted);
    const profit = financialRows.reduce((sum, record) => sum + record.profit, 0);
    const volume = financialRows.reduce((sum, record) => sum + record.amount, 0);
    const modal = reportRows.reduce((sum, record) => sum + parseAmount(getField(record, MODAL_ALIASES)), 0);
    const statusTotals = {
        success: { count: 0, profit: 0, volume: 0 },
        process: { count: 0, profit: 0, volume: 0 },
        failed: { count: 0, profit: 0, volume: 0 },
        refund: { count: 0, profit: 0, volume: 0 }
    };
    reportRows.forEach(record => {
        const className = statusClass(record.status);
        const key = className === 'success' ? 'success' : className === 'failed' ? 'failed' : className === 'refund' ? 'refund' : 'process';
        statusTotals[key].count += 1;
        if (isFinanciallyCounted(record)) {
            statusTotals[key].profit += record.profit;
            statusTotals[key].volume += record.amount;
        }
    });
    document.getElementById('metric-profit').textContent = formatMoney(profit);
    document.getElementById('metric-count').textContent = reportRows.length.toLocaleString('id-ID');
    document.getElementById('metric-modal').textContent = formatMoney(modal);
    document.getElementById('metric-volume').textContent = formatMoney(volume);
    Object.entries(statusTotals).forEach(([key, totals]) => {
        document.getElementById(`report-${key}-count`).textContent = `${totals.count.toLocaleString('id-ID')} transaksi`;
        document.getElementById(`report-${key}-profit`).textContent = formatMoney(totals.profit);
        document.getElementById(`report-${key}-volume`).textContent = formatMoney(totals.volume);
    });
    const options = { day: '2-digit', month: 'short', year: 'numeric' };
    elements.reportRangeLabel.textContent = `${reportRange.from.toLocaleDateString('id-ID', options)} – ${reportRange.to.toLocaleDateString('id-ID', options)}`;
}

function renderAll() {
    renderRows();
}

function selectPeriod(period) {
    document.querySelectorAll('.period-button').forEach(button => button.classList.toggle('is-active', button.dataset.period === period));
    const custom = document.getElementById('report-custom-range');
    custom.hidden = period !== 'custom';
    const today = startOfDay(new Date());
    if (period === 'today') reportRange = { from: today, to: endOfDay(today) };
    if (period === 'yesterday') {
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        reportRange = { from: yesterday, to: endOfDay(yesterday) };
    }
    if (period === 'week') {
        const weekStart = new Date(today);
        weekStart.setDate(weekStart.getDate() - 6);
        reportRange = { from: weekStart, to: endOfDay(today) };
    }
    if (period === 'month') reportRange = { from: new Date(today.getFullYear(), today.getMonth(), 1), to: endOfDay(today) };
    if (period !== 'custom') renderReport();
}

function applyCustomReportRange() {
    const fromValue = document.getElementById('report-from').value;
    const toValue = document.getElementById('report-to').value;
    if (!fromValue || !toValue || fromValue > toValue) {
        window.alert('Pilih rentang tanggal yang valid.');
        return;
    }
    reportRange = { from: startOfDay(new Date(`${fromValue}T00:00:00`)), to: endOfDay(new Date(`${toValue}T00:00:00`)) };
    renderReport();
}

function openEdit(record) {
    activeEdit = record;
    elements.editFields.replaceChildren();
    const fields = record.fields.filter(field => {
        const fieldName = normalizeHeader(field.label);
        const isStatus = ['STATUS', 'STATUSTRANSAKSI'].includes(fieldName);
        const isTokenField = ['TOKEN', 'SN', 'SERIALNUMBER', 'ANGKATOKEN', 'NOMORTOKEN'].includes(fieldName);
        const isPowerField = ['JUMLAH DAYA', 'JUMLAH DAYA TERBARU', 'DAYA TERISI', 'DAYA'].some(name => normalizeHeader(name) === fieldName);
        return !isStatus && (record.isToken || (!isTokenField && !isPowerField));
    });
    fields.forEach(field => {
        const label = document.createElement('label');
        label.className = 'edit-field';
        const caption = document.createElement('span');
        caption.textContent = field.label;
        const normalizedName = normalizeHeader(field.label);
        const isNumeric = NUMERIC_FIELD_NAMES.some(name => normalizeHeader(name) === normalizedName);
        const input = document.createElement('input');
        input.type = isNumeric ? 'number' : 'text';
        if (isNumeric) {
            input.step = '1';
            input.inputMode = 'numeric';
            input.value = field.value ? String(parseAmount(field.value)) : '';
        } else {
            input.value = field.value;
        }
        input.name = field.key;
        input.autocomplete = 'off';
        label.append(caption, input);
        elements.editFields.append(label);
    });
    updateEditProfitPreview();
    elements.dialog.showModal();
}

function updateEditProfitPreview() {
    if (!activeEdit) return;
    const fields = activeEdit.fields.map(field => {
        const input = elements.editForm.elements.namedItem(field.key);
        return input ? { ...field, value: input.value } : field;
    });
    const financials = calculateFinancials({ ...activeEdit, fields });
    document.getElementById('edit-profit-preview').textContent = formatMoney(financials.profit);
}

function printEditedRecord() {
    if (!activeEdit) return;
    const fields = activeEdit.fields.map(field => {
        const input = elements.editForm.elements.namedItem(field.key);
        return input ? { ...field, value: input.value } : field;
    });
    printRecord({ ...activeEdit, fields });
}

function updateEditCalculations(event) {
    if (!activeEdit) return;
    if (activeEdit.source === 'TRANSFER') {
        const changedField = activeEdit.fields.find(field => field.key === event.target.name);
        const changedName = normalizeHeader(changedField?.label);
        if (['TRANSFER', 'NOMINAL', 'NOMINALTRANSFER', 'BIAYA', 'BIAYAADMIN', 'ADMIN'].includes(changedName)) {
            const amountField = activeEdit.fields.find(field => ['TRANSFER', 'NOMINAL', 'NOMINALTRANSFER'].includes(normalizeHeader(field.label)));
            const feeField = activeEdit.fields.find(field => ['BIAYA', 'BIAYAADMIN', 'ADMIN'].includes(normalizeHeader(field.label)));
            const totalField = activeEdit.fields.find(field => normalizeHeader(field.label) === 'JUMLAH');
            const amountInput = amountField && elements.editForm.elements.namedItem(amountField.key);
            const feeInput = feeField && elements.editForm.elements.namedItem(feeField.key);
            const totalInput = totalField && elements.editForm.elements.namedItem(totalField.key);
            if (amountInput && feeInput && totalInput) {
                totalInput.value = String(parseAmount(amountInput.value) + parseAmount(feeInput.value));
            }
        }
    }
    updateEditProfitPreview();
}

function saveLocalEdit(event) {
    event.preventDefault();
    if (!activeEdit) return;
    const overrides = readOverrides();
    const edited = Object.fromEntries(activeEdit.fields.map(field => [field.key, field.value]));
    elements.editForm.querySelectorAll('[name]').forEach(input => { edited[input.name] = input.value; });
    const unchanged = activeEdit.fields.every(field => edited[field.key] === field.value);
    if (unchanged) delete overrides[activeEdit.key];
    else overrides[activeEdit.key] = edited;
    try {
        localStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify(overrides));
        elements.dialog.close();
        loadTransactions();
    } catch (error) {
        window.alert(`Edit lokal tidak dapat disimpan: ${error.message}`);
    }
}

function clearLocalEdits() {
    if (!Object.keys(readOverrides()).length) {
        window.alert('Belum ada edit lokal untuk dihapus.');
        return;
    }
    if (!window.confirm('Hapus semua edit lokal dan tampilkan kembali data asli dari sheet?')) return;
    localStorage.removeItem(ADMIN_STORAGE_KEY);
    loadTransactions();
}

function openTokenReceiptEdit(record) {
    activeTokenEdit = record;
    const token = record.tokenReceipt || buildTokenReceiptData(record, transactions.filter(item => item.source === 'ARSIP')).token;
    const labels = {
        idTrx: 'ID Transaksi',
        idPln: 'ID PLN',
        produk: 'Produk',
        nama: 'Nama',
        tarifDaya: 'Tarif / Daya',
        jumlahDaya: 'Jumlah Daya',
        harga: 'Harga',
        serial: 'Serial Number'
    };
    elements.tokenEditFields.replaceChildren();
    Object.entries(labels).forEach(([key, labelText]) => {
        const label = document.createElement('label');
        label.className = 'edit-field';
        const caption = document.createElement('span');
        caption.textContent = labelText;
        const input = document.createElement('input');
        input.type = key === 'harga' ? 'number' : 'text';
        input.name = key;
        input.value = key === 'harga' ? String(parseAmount(token[key])) : String(token[key] || '');
        input.autocomplete = 'off';
        if (key === 'harga') {
            input.step = '1';
            input.inputMode = 'numeric';
        }
        label.append(caption, input);
        elements.tokenEditFields.append(label);
    });
    elements.tokenEditDialog.showModal();
}

async function saveTokenReceiptEdit(event) {
    event.preventDefault();
    if (!activeTokenEdit) return;
    const edits = readTokenReceiptEdits();
    const edit = {};
    elements.tokenEditForm.querySelectorAll('[name]').forEach(input => { edit[input.name] = input.value; });
    const serial = edit.serial.trim();
    delete edit.serial;
    try {
        await callAdminApi('saveAdminTokenNumber', getAdminSession(), activeTokenEdit.id, serial);
    } catch (error) {
        console.error('Nomor token tidak dapat disimpan ke Google Sheets:', error);
        window.alert(`Nomor token tidak berhasil disimpan ke Google Sheets: ${error.message}`);
        return;
    }

    try {
        if (Object.keys(edit).length) edits[activeTokenEdit.id] = edit;
        else delete edits[activeTokenEdit.id];
        localStorage.setItem(TOKEN_EDIT_STORAGE_KEY, JSON.stringify(edits));
    } catch (error) {
        console.error('Detail struk token lainnya tidak dapat disimpan lokal:', error);
        window.alert(`Nomor token berhasil disimpan ke Google Sheets, tetapi detail struk lainnya tidak dapat disimpan lokal: ${error.message}`);
    }

    try {
        activeTokenEdit.tokenReceipt = {
            ...buildTokenReceiptData(activeTokenEdit, transactions.filter(item => item.source === 'ARSIP')).token,
            serial
        };
        elements.tokenEditDialog.close();
        activeTokenEdit = null;
        renderAll();
    } catch (error) {
        console.error('Struk token tidak dapat diperbarui setelah penyimpanan:', error);
        window.alert(`Nomor token berhasil disimpan, tetapi tampilan struk tidak dapat diperbarui: ${error.message}`);
    }
}

function receiptLayout(record) {
    const rows = [];
    const add = (text, align = 'left', emphasis = 'normal') => rows.push({ text: String(text ?? ''), align, emphasis });
    const separator = () => add('--------------------------------');
    const wrapText = (text, width) => {
        const words = String(text || '-').split(/\s+/);
        const lines = [];
        let line = '';
        words.forEach(word => {
            while (word.length > width) {
                if (line) lines.push(line);
                lines.push(word.slice(0, width));
                word = word.slice(width);
                line = '';
            }
            if (line && `${line} ${word}`.length > width) {
                lines.push(line);
                line = word;
            } else {
                line = `${line}${line ? ' ' : ''}${word}`;
            }
        });
        if (line || !lines.length) lines.push(line || '-');
        return lines;
    };
    const field = (label, value) => {
        const prefix = `${String(label).padEnd(16, ' ')}: `;
        const values = wrapText(value, 32 - prefix.length);
        add(prefix + values[0]);
        values.slice(1).forEach(valueLine => add(`${' '.repeat(prefix.length)}${valueLine}`));
    };
    const storeHeader = title => {
        add('NK JAYA CELL', 'center', 'bold');
        add(title, 'center');
    };

    if (record.source === 'TRANSFER') {
        const transactionDate = record.date || parseSheetDate(record.dateText);
        const dateText = transactionDate
            ? transactionDate.toLocaleDateString('id-ID')
            : String(record.dateText || '-').split(/[ ,]+\d{1,2}[.:]\d{2}/)[0];
        const timeText = transactionDate
            ? transactionDate.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
            : '-';
        storeHeader('BUKTI TRANSFER BANK');
        add('Banjar Pasar, Desa Melaya, Jembrana, BALI', 'center');
        add('');
        separator();
        field('ID Transaksi', record.id);
        field('Tanggal', dateText);
        field('Waktu', timeText);
        field('Status', normalizeTransferStatus(record.status));
        separator();
        add('DATA PENERIMA');
        field('Bank Tujuan', record.product);
        field('No. Rekening', record.contact);
        field('Nama', record.customer);
        const note = getField(record, ['CATATAN PESAN PENERIMA', 'CATATAN', 'PESAN PENERIMA']).trim();
        if (note) field('Catatan', note);
        separator();
        field('Nominal Transfer', formatMoney(parseAmount(getField(record, ['TRANSFER', 'NOMINAL', 'NOMINAL TRANSFER']))));
        field('Biaya Admin', formatMoney(parseAmount(getField(record, ['BIAYA', 'BIAYA ADMIN', 'ADMIN']))));
        separator();
        field('Total', formatMoney(record.amount));
        add('');
        add('Simpan resi ini sebagai bukti transaksi yang sah.', 'center');
    } else {
        const token = record.tokenReceipt || {};
        const isToken = record.isToken || /TOKEN|PLN/i.test(`${record.product} ${getField(record, ['KATEGORI'])}`);
        storeHeader(isToken ? 'STRUK TOKEN LISTRIK' : 'STRUK TRANSAKSI');
        add(statusNormalize(record.status) || 'DIPROSES');
        add(formatDate(record.date || record.dateText));
        separator();
        if (isToken) {
            field('ID TRX', token.idTrx || record.id);
            field('ID PLN', token.idPln || record.contact);
            field('PRODUK', token.produk || record.product);
            field('NAMA', token.nama);
            field('TARIF/DAYA', token.tarifDaya);
            field('JUMLAH DAYA', token.jumlahDaya);
            field('HARGA', formatMoney(parseAmount(token.harga || record.amount)));
            separator();
            add('***Token serial number***', 'center', 'bold');
            add(token.serial || '-', 'center', 'large');
            separator();
            add('INPUT TOKEN SERIAL NUMBER PADA MCB PEMILIK METERAN', 'center');
        } else {
            field('ID Transaksi', record.id);
            field('Produk', record.product);
            field('ID/No. Target', getField(record, ['ID PLN', 'IDPEL', 'NOMOR METER', 'NOMOR', 'TARGET']) || record.contact);
            separator();
            field('Total Bayar', formatMoney(record.amount));
        }
        add('');
        add('Terima kasih', 'center');
    }
    return rows;
}

function normalizeTransferStatus(value) {
    const status = statusNormalize(value);
    if (status.includes('REFUND') || status.includes('PENGEMBALIAN')) return 'REFUND';
    if (status.includes('LUNAS') || status.includes('SUKSES')) return 'SUKSES';
    if (status.includes('GAGAL') || status.includes('FAILED')) return 'GAGAL';
    return 'PROSES';
}

function getStandalonePrinterUrl() {
    const url = new URL(ADMIN_PRINTER_URL);
    if (url.protocol !== 'https:' || url.pathname !== '/nkjayacell/admin-printer.html') {
        throw new Error('URL web printer tidak valid.');
    }
    return url;
}

function openStandalonePrinter(record = null, test = false) {
    let url;
    try {
        url = getStandalonePrinterUrl();
    } catch (error) {
        window.alert(error.message);
        return;
    }
    if (record?.id) {
        url.searchParams.set('id', String(record.id));
        url.searchParams.set('source', record.source === 'TRANSFER' ? 'TRANSFER' : 'ARSIP');
        url.searchParams.set('panel', '1');
    } else if (test) {
        url.searchParams.set('test', '1');
    } else {
        url.searchParams.delete('id');
        url.searchParams.delete('source');
        url.searchParams.delete('panel');
        url.searchParams.delete('test');
    }

    let printerWindow = null;
    let handshakeTimeout;
    const receiptData = record?.id ? {
        type: 'NKJC_PRINTER_RECEIPT',
        id: String(record.id),
        source: record.source === 'TRANSFER' ? 'TRANSFER' : 'ARSIP',
        status: record.status,
        fields: record.fields.map(field => ({ label: field.label, value: field.value })),
        token: record.tokenReceipt || null
    } : null;
    const handlePrinterReady = event => {
        const data = event.data;
        if (!printerWindow || event.source !== printerWindow || !receiptData
            || data?.type !== 'NKJC_PRINTER_READY'
            || normalizeHeader(data.id) !== normalizeHeader(receiptData.id)
            || data.source !== receiptData.source) return;
        printerWindow.postMessage(receiptData, url.origin);
        window.removeEventListener('message', handlePrinterReady);
        window.clearTimeout(handshakeTimeout);
    };
    if (receiptData) window.addEventListener('message', handlePrinterReady);
    printerWindow = window.open(url.href, '_blank');
    if (!printerWindow) {
        window.removeEventListener('message', handlePrinterReady);
        window.alert('Tab web printer diblokir browser. Izinkan pop-up untuk panel admin lalu coba lagi.');
        return;
    }
    if (receiptData) {
        handshakeTimeout = window.setTimeout(() => {
            window.removeEventListener('message', handlePrinterReady);
        }, 15000);
    }
}

function printRecord(record) {
    openStandalonePrinter(record);
}

async function testPrinter() {
    openStandalonePrinter(null, true);
}

async function copyTableValue(button) {
    const value = button.dataset.copy || '';
    if (!value) return;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
        } else {
            const input = document.createElement('textarea');
            input.value = value;
            input.style.position = 'fixed';
            input.style.opacity = '0';
            document.body.append(input);
            input.select();
            const copied = document.execCommand('copy');
            input.remove();
            if (!copied) throw new Error('Clipboard tidak tersedia.');
        }
        const icon = button.querySelector('i');
        icon.className = 'fas fa-check';
        button.title = 'Tersalin';
        button.setAttribute('aria-label', 'Tersalin');
        window.setTimeout(() => {
            icon.className = 'far fa-copy';
            button.title = button.dataset.copyLabel;
            button.setAttribute('aria-label', button.dataset.copyLabel);
        }, 1200);
    } catch (error) {
        console.error('Gagal menyalin nilai transaksi:', error);
        window.alert('Tidak dapat menyalin. Periksa izin clipboard browser.');
    }
}

function callAdminApi(method, ...args) {
    if (typeof google === 'undefined' || !google.script || !google.script.run) {
        return Promise.reject(new Error('Panel harus dibuka dari deployment Google Apps Script.'));
    }
    return new Promise((resolve, reject) => {
        const runner = google.script.run
            .withSuccessHandler(resolve)
            .withFailureHandler(error => reject(new Error(error.message || 'Permintaan ke server gagal.')));
        runner[method](...args);
    });
}

function getAdminSession() {
    return localStorage.getItem(ADMIN_SESSION_KEY) || '';
}

function setAuthMessage(message) {
    elements.authMessage.textContent = message;
}

function showAuthMode() {
    elements.authTitle.textContent = 'Masuk ke panel transaksi';
    elements.authDescription.textContent = 'Masukkan username dan password admin.';
    elements.authButtonLabel.textContent = 'Masuk';
}

function unlockAdmin(token) {
    localStorage.setItem(ADMIN_SESSION_KEY, token);
    elements.authGate.hidden = true;
    elements.app.hidden = false;
    elements.authPassword.value = '';
    loadTransactions();
    loadSiteAccessSettings();
}

async function logoutAdmin() {
    const token = getAdminSession();
    localStorage.removeItem(ADMIN_SESSION_KEY);
    elements.app.hidden = true;
    elements.authGate.hidden = false;
    showAuthMode();
    setAuthMessage('');
    if (!token) return;
    try {
        await callAdminApi('logoutAdmin', token);
        setAuthMessage('Anda berhasil logout.');
    } catch (error) {
        console.error('Gagal mengakhiri sesi admin di server:', error);
        setAuthMessage('Logout lokal berhasil, tetapi sesi server tidak dapat dihapus. Sesi akan kedaluwarsa otomatis.');
    }
}

async function restoreAdminSession() {
    const token = getAdminSession();
    if (!token) return;
    try {
        if (await callAdminApi('validateAdminSession', token)) {
            unlockAdmin(token);
        } else {
            localStorage.removeItem(ADMIN_SESSION_KEY);
            setAuthMessage('Sesi telah kedaluwarsa. Silakan login kembali.');
        }
    } catch (error) {
        console.error('Gagal memeriksa sesi admin:', error);
        setAuthMessage(`Sesi tidak dapat diperiksa: ${error.message}`);
    }
}

function bindEvents() {
    document.getElementById('site-access-toggle').addEventListener('click', () => {
        if (!siteAccessSettings) return;
        simpanPengaturanAksesWeb(
            !siteAccessSettings.enabled,
            document.getElementById('site-access-message-input').value
        );
    });
    document.getElementById('site-access-save-message').addEventListener('click', () => {
        if (!siteAccessSettings) return;
        simpanPengaturanAksesWeb(
            siteAccessSettings.enabled,
            document.getElementById('site-access-message-input').value
        );
    });
    elements.authForm.addEventListener('submit', async event => {
        event.preventDefault();
        elements.authButton.disabled = true;
        setAuthMessage('Memeriksa akun...');
        try {
            const result = await callAdminApi('loginAdmin', elements.authUsername.value.trim(), elements.authPassword.value);
            if (!result || !result.token) throw new Error('Server tidak mengembalikan sesi login.');
            unlockAdmin(result.token);
            setAuthMessage('');
        }
        catch (error) {
            console.error('Login admin gagal:', error);
            setAuthMessage(error.message || 'Login gagal. Periksa username dan password.');
        } finally { elements.authButton.disabled = false; }
    });
    document.getElementById('logout-button').addEventListener('click', logoutAdmin);
    document.getElementById('refresh-button').addEventListener('click', () => {
        loadTransactions();
        loadSiteAccessSettings();
    });
    document.getElementById('clear-edits-button').addEventListener('click', clearLocalEdits);
    const printSettingsDialog = document.getElementById('print-settings-dialog');
    document.getElementById('print-settings-button').addEventListener('click', () => {
        printSettingsDialog.showModal();
    });
    document.getElementById('connect-printer-button').addEventListener('click', () => {
        openStandalonePrinter();
    });
    document.getElementById('test-print-button').addEventListener('click', testPrinter);
    const transferAppSettingsDialog = document.getElementById('transfer-app-settings-dialog');
    document.getElementById('transfer-app-settings-button').addEventListener('click', openTransferAppSettings);
    document.getElementById('transfer-app-settings-form').addEventListener('submit', saveTransferAppSettings);
    document.getElementById('close-transfer-app-settings').addEventListener('click', () => transferAppSettingsDialog.close());
    document.getElementById('cancel-transfer-app-settings').addEventListener('click', () => transferAppSettingsDialog.close());
    document.getElementById('add-transfer-app-button').addEventListener('click', () => {
        transferAppSettingsDraft.push({ name: '', fee: 0 });
        renderTransferAppSettingsEditor();
        document.querySelector('.transfer-app-setting-row:last-child .transfer-app-name')?.focus();
    });
    document.getElementById('transfer-app-settings-list').addEventListener('click', event => {
        const button = event.target.closest('.remove-transfer-app-button');
        if (!button) return;
        transferAppSettingsDraft.splice(Number(button.dataset.index), 1);
        renderTransferAppSettingsEditor();
    });
    transferAppSettingsDialog.addEventListener('click', event => {
        if (event.target === transferAppSettingsDialog) transferAppSettingsDialog.close();
    });
    document.getElementById('close-print-settings').addEventListener('click', () => printSettingsDialog.close());
    document.getElementById('close-print-settings-footer').addEventListener('click', () => printSettingsDialog.close());
    printSettingsDialog.addEventListener('click', event => {
        if (event.target === printSettingsDialog) printSettingsDialog.close();
    });
    document.getElementById('search-filters').addEventListener('click', applyTransactionFilters);
    document.querySelectorAll('.period-button').forEach(button => button.addEventListener('click', () => selectPeriod(button.dataset.period)));
    document.getElementById('apply-report-range').addEventListener('click', applyCustomReportRange);
    document.getElementById('export-button').addEventListener('click', exportExcelWorkbook);
    document.getElementById('print-edit-thermal').addEventListener('click', printEditedRecord);
    document.getElementById('load-more-transactions').addEventListener('click', loadMoreTransactions);
    document.getElementById('select-all-transactions').addEventListener('change', event => {
        elements.rows.querySelectorAll('input[data-action="select"]').forEach(checkbox => {
            const key = checkbox.dataset.key;
            if (event.target.checked) selectedAdminTransactions.add(key);
            else selectedAdminTransactions.delete(key);
            checkbox.checked = event.target.checked;
            checkbox.closest('tr').classList.toggle('is-selected', event.target.checked);
        });
        updateSelectedTransactionsSummary();
    });
    document.getElementById('selected-paid-amount').addEventListener('input', updateSelectedTransactionsSummary);
    elements.rows.addEventListener('click', event => {
        const button = event.target.closest('button[data-action]');
        if (!button) return;
        if (button.dataset.action === 'copy') {
            button.dataset.copyLabel = button.getAttribute('aria-label');
            copyTableValue(button);
            return;
        }
        const record = transactions.find(item => item.key === button.dataset.key);
        if (!record) return;
        if (button.dataset.action === 'save-failure-description') {
            const statusControl = button.closest('.status-control');
            const select = statusControl.querySelector('select[data-action="status"]');
            const description = statusControl.querySelector('[data-action="failure-description"]').value;
            saveTransactionStatus(record, select, description, button);
            return;
        }
        if (button.dataset.action === 'edit-token') openTokenReceiptEdit(record);
        if (button.dataset.action === 'edit') openEdit(record);
        if (button.dataset.action === 'print') printRecord(record);
    });
    elements.rows.addEventListener('change', event => {
        const checkbox = event.target.closest('input[data-action="select"]');
        if (checkbox) {
            if (checkbox.checked) selectedAdminTransactions.add(checkbox.dataset.key);
            else selectedAdminTransactions.delete(checkbox.dataset.key);
            checkbox.closest('tr').classList.toggle('is-selected', checkbox.checked);
            updateSelectedTransactionsSummary();
            return;
        }
        const applicationSelect = event.target.closest('select[data-action="application"]');
        if (applicationSelect) {
            const record = transactions.find(item => item.key === applicationSelect.dataset.key);
            if (record) saveTransactionApplication(record, applicationSelect);
            return;
        }
        const select = event.target.closest('select[data-action="status"]');
        if (!select) return;
        const record = transactions.find(item => item.key === select.dataset.key);
        if (!record) return;
        if (select.value === 'GAGAL') {
            const failureControl = select.closest('.status-control').querySelector('[data-failure-control]');
            select.classList.remove('pending', 'success', 'refund');
            select.classList.add('failed');
            failureControl.hidden = false;
            failureControl.querySelector('[data-action="failure-description"]').focus();
            return;
        }
        saveTransactionStatus(record, select);
    });
    elements.editForm.addEventListener('submit', saveLocalEdit);
    elements.tokenEditForm.addEventListener('submit', saveTokenReceiptEdit);
    elements.editFields.addEventListener('input', updateEditCalculations);
    document.getElementById('close-edit').addEventListener('click', () => elements.dialog.close());
    document.getElementById('cancel-edit').addEventListener('click', () => elements.dialog.close());
    document.getElementById('close-token-edit').addEventListener('click', () => elements.tokenEditDialog.close());
    document.getElementById('cancel-token-edit').addEventListener('click', () => elements.tokenEditDialog.close());
    elements.dialog.addEventListener('click', event => { if (event.target === elements.dialog) elements.dialog.close(); });
    elements.tokenEditDialog.addEventListener('click', event => { if (event.target === elements.tokenEditDialog) elements.tokenEditDialog.close(); });
    elements.tokenEditDialog.addEventListener('close', () => { activeTokenEdit = null; });
}

initializeTransactionDateFilters();
bindEvents();
showAuthMode();
restoreAdminSession();