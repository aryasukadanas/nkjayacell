/**
 * Endpoint utama untuk riwayat transaksi dan penyimpanan pesanan.
 * Ganti doGet/doPost pada project Apps Script penerima dengan versi ini.
 */
function doGet(e) {
  if (e && e.parameter && e.parameter.page === 'admin') {
    return serveAdminPanel_();
  }

  if (e && e.parameter && e.parameter.action === 'siteAccess') {
    const callback = String(e.parameter.callback || '');
    if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(callback)) {
      return ContentService.createTextOutput('Invalid callback')
        .setMimeType(ContentService.MimeType.TEXT);
    }

    let response;
    try {
      response = readPublicSiteAccessSettings_();
    } catch (error) {
      console.error('Gagal membaca status akses web publik:', error);
      response = { error: 'Status akses web tidak dapat dibaca.' };
    }
    return ContentService.createTextOutput(`${callback}(${JSON.stringify(response)});`)
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('ARSIP');
    if (!sheet) throw new Error('Sheet "ARSIP" tidak ditemukan.');

    const data = sheet.getDataRange().getValues();
    const targetNomor = e && e.parameter ? e.parameter.nomor : '';
    const result = [];

    if (!targetNomor) {
      return ContentService.createTextOutput(JSON.stringify([]))
        .setMimeType(ContentService.MimeType.JSON);
    }

    const queryBersih = targetNomor.toString().trim().toLowerCase();

    for (let i = data.length - 1; i >= 1; i -= 1) {
      const idTx = data[i][0] ? data[i][0].toString().trim().toLowerCase() : '';
      const noHp = data[i][2] ? data[i][2].toString().trim().toLowerCase() : '';

      if (noHp === queryBersih || idTx === queryBersih) {
        result.push({
          id_transaksi: data[i][0],
          tgl: data[i][1],
          nomor: data[i][2],
          produk: data[i][3],
          harga_asli: data[i][4],
          harga: data[i][5],
          status: data[i][6]
        });
      }

      if (result.length >= 5) break;
    }

    return ContentService.createTextOutput(JSON.stringify(result))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    console.error('doGet Error: ' + err.message);
    return ContentService.createTextOutput(
      JSON.stringify({ error: err.message })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Menyimpan transaksi dari web produk/game atau web transfer bank.
 */
function doPost(e) {
  const requestId = Utilities.getUuid();
  const postData = e && e.postData ? e.postData : {};
  const rawBody = String(postData.contents || '');
  const contentType = String(postData.type || '');
  const parameters = normalizeRequestParameters_(e && e.parameter);
  const parameterKeys = Object.keys(parameters);

  try {
    const siteAccess = readPublicSiteAccessSettings_();
    if (!siteAccess.enabled) throw new Error(siteAccess.message);

    let bodyData = {};

    if (rawBody.trim()) {
      bodyData = parsePostBody_(rawBody, contentType);
    }

    const data = Object.assign({}, parameters, bodyData);

    console.log(JSON.stringify({
      event: 'POST_RECEIVED',
      requestId,
      contentType,
      bodyLength: rawBody.length,
      parameterKeys,
      bodyKeys: Object.keys(bodyData),
      payload: redactRequestData_(data)
    }));

    const rekening = firstRequestValue_(data, [
      'rekening', 'nomor_rekening', 'no_rekening'
    ]);

    if (rekening) {
      const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Transfer');
      if (!sheet) throw new Error('Sheet "Transfer" tidak ditemukan.');

      const idTransaksi = firstRequestValue_(data, [
        'id_transaksi', 'id_trx', 'id'
      ]) || 'TRF-FALLBACK-' + Utilities.getUuid();
      const nominal = parseRequestAmount_(firstRequestValue_(data, ['nominal', 'harga_asli']));
      const namaPengirim = firstRequestValue_(data, ['nama_pengirim']);
      const nikPengirim = firstRequestValue_(data, ['nik_pengirim']);
      const hpPengirim = firstRequestValue_(data, ['hp_pengirim']);
      const tujuanTransaksi = firstRequestValue_(data, ['tujuan_transaksi']);
      const perluKyc = nominal >= 2000000;

      if (perluKyc && (!namaPengirim || !/^\d{16}$/.test(nikPengirim) || !hpPengirim || !tujuanTransaksi)) {
        throw new Error('Identitas pengirim lengkap dengan NIK 16 digit wajib untuk transfer minimal Rp2.000.000.');
      }

      const rowData = [
        idTransaksi,
        firstRequestValue_(data, ['tanggal', 'tgl', 'waktu']) ||
          new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' }),
        firstRequestValue_(data, ['kategori', 'category']) || 'KIRIM UANG',
        firstRequestValue_(data, ['bank', 'bank_tujuan']) || '',
        "'" + rekening,
        firstRequestValue_(data, ['nama_pemilik', 'nama', 'pelanggan']) || 'PELANGGAN BARU',
        nominal,
        parseRequestAmount_(firstRequestValue_(data, ['admin', 'biaya_admin'])),
        parseRequestAmount_(firstRequestValue_(data, ['total', 'total_transfer', 'harga'])),
        firstRequestValue_(data, ['status']) || 'Pending',
        firstRequestValue_(data, ['catatan', 'keterangan']) || '',
        '',
        perluKyc ? namaPengirim : '',
        perluKyc ? nikPengirim : '',
        perluKyc ? hpPengirim : '',
        perluKyc ? tujuanTransaksi : ''
      ];

      appendRequestRow_(sheet, rowData);

      console.log(JSON.stringify({
        event: 'POST_SAVED',
        requestId,
        destination: 'Transfer',
        idTransaksi: redactLogValue_(idTransaksi),
        row: sheet.getLastRow()
      }));

      return ContentService.createTextOutput(JSON.stringify({
        status: 'sukses',
        id_transaksi: idTransaksi
      })).setMimeType(ContentService.MimeType.JSON);
    }

    const nomor = firstRequestValue_(data, [
      'nomor', 'target', 'nomor_hp', 'no_hp', 'id_pelanggan'
    ]);
    const produk = firstRequestValue_(data, [
      'produk', 'nama_produk', 'product'
    ]);

    if (nomor || produk) {
      if (!nomor) throw new Error('Field nomor/target transaksi produk atau game kosong.');
      if (!produk) throw new Error('Field produk transaksi produk atau game kosong.');

      const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('ARSIP');
      if (!sheet) throw new Error('Sheet "ARSIP" tidak ditemukan.');

      const idTransaksi = firstRequestValue_(data, [
        'id_transaksi', 'id_trx', 'id'
      ]) || 'NKJ-FALLBACK-' + Utilities.getUuid();

      const rowData = [
        idTransaksi,
        firstRequestValue_(data, ['tanggal', 'tgl', 'waktu']) ||
          new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' }),
        nomor,
        produk,
        parseRequestAmount_(firstRequestValue_(data, ['harga_asli', 'nominal', 'harga'])),
        parseRequestAmount_(firstRequestValue_(data, [
          'total_transfer', 'total_bayar', 'total', 'harga_final', 'harga'
        ])),
        firstRequestValue_(data, ['status']) || 'PROSES'
      ];

      appendRequestRow_(sheet, rowData);

      console.log(JSON.stringify({
        event: 'POST_SAVED',
        requestId,
        destination: 'ARSIP',
        idTransaksi: redactLogValue_(idTransaksi),
        row: sheet.getLastRow()
      }));

      return ContentService.createTextOutput('Sukses')
        .setMimeType(ContentService.MimeType.TEXT);
    }

    throw new Error('Format data POST tidak dikenali: field rekening atau nomor/produk tidak ditemukan.');
  } catch (error) {
    console.error(JSON.stringify({
      event: 'POST_FAILED',
      requestId,
      contentType,
      bodyLength: rawBody.length,
      parameterKeys,
      message: error && error.message ? error.message : String(error),
      stack: error && error.stack ? error.stack : ''
    }));

    return ContentService.createTextOutput(
      'Error: ' + (error && error.message ? error.message : String(error))
    ).setMimeType(ContentService.MimeType.TEXT);
  }
}

function parsePostBody_(rawBody, contentType) {
  const trimmedBody = rawBody.trim();

  if (trimmedBody.startsWith('{')) {
    const parsed = JSON.parse(trimmedBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Payload JSON harus berupa object.');
    }
    return parsed;
  }

  if (/multipart\/form-data/i.test(contentType)) {
    return parseMultipartBody_(rawBody, contentType);
  }

  if (/application\/x-www-form-urlencoded/i.test(contentType) || trimmedBody.includes('=')) {
    return parseUrlEncodedBody_(trimmedBody);
  }

  return {};
}

function parseMultipartBody_(body, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) throw new Error('Boundary multipart tidak ditemukan.');

  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const result = {};

  body.split('--' + boundary).forEach(part => {
    const separatorIndex = part.indexOf('\r\n\r\n');
    if (separatorIndex < 0) return;

    const headers = part.slice(0, separatorIndex);
    const nameMatch = headers.match(/content-disposition:[^\r\n]*\bname="([^"]+)"/i);
    if (!nameMatch) return;

    const value = part.slice(separatorIndex + 4)
      .replace(/\r\n$/, '')
      .replace(/--\s*$/, '');

    result[nameMatch[1]] = value;
  });

  return result;
}

function parseUrlEncodedBody_(body) {
  const result = {};

  body.split('&').forEach(pair => {
    if (!pair) return;
    const separatorIndex = pair.indexOf('=');
    const rawKey = separatorIndex < 0 ? pair : pair.slice(0, separatorIndex);
    const rawValue = separatorIndex < 0 ? '' : pair.slice(separatorIndex + 1);

    const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    const value = decodeURIComponent(rawValue.replace(/\+/g, ' '));
    result[key] = value;
  });

  return result;
}

function normalizeRequestParameters_(parameters) {
  const result = {};
  if (!parameters) return result;

  Object.keys(parameters).forEach(key => {
    const value = parameters[key];
    result[key] = Array.isArray(value) ? value[0] : value;
  });

  return result;
}

function firstRequestValue_(data, aliases) {
  const normalized = {};

  Object.keys(data || {}).forEach(key => {
    normalized[normalizeRequestKey_(key)] = data[key];
  });

  for (const alias of aliases) {
    const value = normalized[normalizeRequestKey_(alias)];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }

  return '';
}

function normalizeRequestKey_(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseRequestAmount_(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value) : 0;
  }

  const digits = String(value || '').replace(/[^\d-]/g, '');
  const amount = Number(digits);
  return Number.isFinite(amount) ? amount : 0;
}

function appendRequestRow_(sheet, rowData) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    throw new Error('Spreadsheet sedang menerima transaksi lain. Silakan coba lagi.');
  }

  try {
    const idTransaksi = normalizeTransactionId_(rowData[0]);
    if (!idTransaksi) throw new Error('ID transaksi wajib diisi.');

    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const transactionSheets = ['ARSIP', 'Transfer'];
    const duplicateFound = transactionSheets.some(sheetName => {
      const transactionSheet = spreadsheet.getSheetByName(sheetName);
      if (!transactionSheet || transactionSheet.getLastRow() <= 1) return false;

      const ids = transactionSheet
        .getRange(2, 1, transactionSheet.getLastRow() - 1, 1)
        .getDisplayValues();
      return ids.some(row => normalizeTransactionId_(row[0]) === idTransaksi);
    });
    if (duplicateFound) {
      throw new Error(`ID transaksi ${idTransaksi} sudah pernah digunakan. Transaksi duplikat tidak disimpan.`);
    }

    sheet.appendRow(rowData);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function normalizeTransactionId_(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function redactRequestData_(data) {
  const redacted = {};

  Object.keys(data || {}).forEach(key => {
    if (/nik|nama_pengirim|tujuan_transaksi/i.test(key)) {
      redacted[key] = '[REDACTED]';
      return;
    }

    const sensitive = /nomor|target|rekening|phone|hp|id_transaksi|id_trx/i.test(key);
    redacted[key] = sensitive ? redactLogValue_(data[key]) : data[key];
  });

  return redacted;
}

function redactLogValue_(value) {
  const text = String(value == null ? '' : value);
  if (text.length <= 4) return '****';
  return '*'.repeat(Math.max(4, text.length - 4)) + text.slice(-4);
}
