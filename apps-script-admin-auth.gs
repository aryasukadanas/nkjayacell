const ADMIN_SESSION_PREFIX = 'NKJC_ADMIN_SESSION_';
const ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_LOGIN_ATTEMPT_TTL_SECONDS = 15 * 60;
const ADMIN_MAX_LOGIN_ATTEMPTS = 10;
const ADMIN_TRANSFER_APP_SETTINGS_PROPERTY = 'ADMIN_TRANSFER_APP_SETTINGS';
const PUBLIC_SITE_ACCESS_SETTINGS_PROPERTY = 'PUBLIC_SITE_ACCESS_SETTINGS';
const DEFAULT_PUBLIC_SITE_ACCESS_SETTINGS = {
  enabled: true,
  message: 'Layanan sedang dalam pemeliharaan. Silakan coba kembali beberapa saat lagi.'
};
const DEFAULT_ADMIN_TRANSFER_APPS_ = [
  { name: 'BRILINK', fee: 0 },
  { name: 'BUKU AGEN', fee: 0 },
  { name: 'MITRA SHOPEE', fee: 0 },
  { name: 'MITRA BUKALAPAK', fee: 0 }
];

function serveAdminPanel_() {
  return HtmlService.createTemplateFromFile('admin')
    .evaluate()
    .setTitle('Admin Transaksi | NK JAYA CELL')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function includeAdminAsset_(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function loginAdmin(username, password) {
  const properties = PropertiesService.getScriptProperties();
  const configuredUsername = properties.getProperty('ADMIN_USERNAME');
  const configuredPassword = properties.getProperty('ADMIN_PASSWORD');
  if (!configuredUsername || !configuredPassword) {
    throw new Error('Kredensial admin belum dikonfigurasi di Script Properties.');
  }

  const normalizedUsername = String(username || '').trim().toLowerCase();
  const attemptCache = CacheService.getScriptCache();
  const attemptKey = `admin_login_${sha256Hex_(normalizedUsername)}`;
  const attempts = Number(attemptCache.get(attemptKey) || 0);
  if (attempts >= ADMIN_MAX_LOGIN_ATTEMPTS) {
    throw new Error('Terlalu banyak percobaan login. Coba lagi setelah 15 menit.');
  }

  if (normalizedUsername !== configuredUsername.trim().toLowerCase() ||
      String(password || '') !== configuredPassword) {
    attemptCache.put(attemptKey, String(attempts + 1), ADMIN_LOGIN_ATTEMPT_TTL_SECONDS);
    throw new Error('Username atau password salah.');
  }

  attemptCache.remove(attemptKey);
  const now = Date.now();
  removeExpiredAdminSessions_(properties, now);
  const token = Utilities.getUuid();
  properties.setProperty(ADMIN_SESSION_PREFIX + token, JSON.stringify({
    username: configuredUsername,
    expiresAt: now + ADMIN_SESSION_TTL_MS
  }));
  return { token, expiresAt: now + ADMIN_SESSION_TTL_MS };
}

function validateAdminSession(token) {
  return Boolean(readAdminSession_(token));
}

function logoutAdmin(token) {
  const sessionToken = String(token || '');
  if (!/^[0-9a-f-]{36}$/i.test(sessionToken)) return false;
  PropertiesService.getScriptProperties().deleteProperty(ADMIN_SESSION_PREFIX + sessionToken);
  return true;
}

function getAdminSheetCsv(token, source) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');
  const requestedSource = String(source || '').trim().toUpperCase();
  const sheetName = adminSheetName_(requestedSource);
  if (!sheetName) throw new Error('Sumber data admin tidak dikenal.');
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) throw new Error(`Sheet "${sheetName}" tidak ditemukan.`);
  return sheet.getDataRange().getDisplayValues().map(row => row.map(csvEscape_).join(',')).join('\r\n');
}

function getAdminTransferAppSettings(token) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');
  return readAdminTransferAppSettings_();
}

function saveAdminTransferAppSettings(token, applications) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');
  if (!Array.isArray(applications) || applications.length > 30) {
    throw new Error('Daftar aplikasi tidak valid. Maksimal 30 aplikasi.');
  }

  const seenNames = new Set();
  const validatedApplications = applications.map(application => {
    const name = String(application && application.name || '').trim();
    const fee = Number(application && application.fee);
    const normalizedName = normalizeAdminHeader_(name);
    if (!name || name.length > 50 || !normalizedName) {
      throw new Error('Nama aplikasi wajib diisi dan maksimal 50 karakter.');
    }
    if (seenNames.has(normalizedName)) throw new Error(`Nama aplikasi "${name}" duplikat.`);
    if (!Number.isSafeInteger(fee) || fee < 0 || fee > 1000000000) {
      throw new Error(`Biaya aplikasi "${name}" harus berupa angka bulat dari Rp0 sampai Rp1.000.000.000.`);
    }
    seenNames.add(normalizedName);
    return { name, fee };
  });

  PropertiesService.getScriptProperties().setProperty(
    ADMIN_TRANSFER_APP_SETTINGS_PROPERTY,
    JSON.stringify(validatedApplications)
  );
  return validatedApplications;
}

function getAdminSiteAccessSettings(token) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');
  return readPublicSiteAccessSettings_();
}

function saveAdminSiteAccessSettings(token, enabled, message) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');
  if (typeof enabled !== 'boolean') throw new Error('Status akses web tidak valid.');

  const normalizedMessage = String(message || '').trim();
  if (!normalizedMessage || normalizedMessage.length > 500) {
    throw new Error('Keterangan wajib diisi dan maksimal 500 karakter.');
  }

  const settings = { enabled, message: normalizedMessage };
  PropertiesService.getScriptProperties().setProperty(
    PUBLIC_SITE_ACCESS_SETTINGS_PROPERTY,
    JSON.stringify(settings)
  );
  return settings;
}

function readPublicSiteAccessSettings_() {
  const serialized = PropertiesService.getScriptProperties().getProperty(PUBLIC_SITE_ACCESS_SETTINGS_PROPERTY);
  if (!serialized) return { ...DEFAULT_PUBLIC_SITE_ACCESS_SETTINGS };

  let settings;
  try {
    settings = JSON.parse(serialized);
  } catch (error) {
    console.error('Pengaturan akses web tersimpan dalam format yang tidak valid:', error);
    throw new Error('Pengaturan akses web tersimpan tidak dapat dibaca.');
  }
  if (!settings || typeof settings.enabled !== 'boolean' || typeof settings.message !== 'string') {
    throw new Error('Format pengaturan akses web tersimpan tidak valid.');
  }

  const message = settings.message.trim();
  if (!message || message.length > 500) throw new Error('Keterangan akses web tersimpan tidak valid.');
  return { enabled: settings.enabled, message };
}

function updateAdminTransactionApplication(token, source, transactionId, applicationName) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');

  const requestedSource = String(source || '').trim().toUpperCase();
  if (requestedSource !== 'TRANSFER') {
    throw new Error('Pilihan aplikasi hanya dapat disimpan untuk transaksi transfer.');
  }

  const requestedName = String(applicationName || '').trim();
  const applications = readAdminTransferAppSettings_();
  const selectedApplication = requestedName
    ? applications.find(application => normalizeAdminHeader_(application.name) === normalizeAdminHeader_(requestedName))
    : null;
  if (requestedName && !selectedApplication) throw new Error('Aplikasi tidak tersedia. Muat ulang panel lalu coba lagi.');

  const normalizedId = normalizeAdminHeader_(transactionId);
  if (!normalizedId) throw new Error('ID transaksi wajib diisi.');
  const sheetName = adminSheetName_(requestedSource);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) throw new Error(`Sheet "${sheetName}" tidak ditemukan.`);

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Sheet sedang diperbarui. Tunggu sebentar lalu coba lagi.');
  try {
    const values = sheet.getDataRange().getDisplayValues();
    if (!values.length) throw new Error(`Sheet "${sheetName}" kosong.`);

    const headers = values[0].map(normalizeAdminHeader_);
    const idColumn = headers.findIndex(header => ['IDTRANSAKSI', 'IDTRX', 'ID'].includes(header));
    if (idColumn < 0) throw new Error(`Kolom ID transaksi tidak ditemukan pada sheet "${sheetName}".`);

    const matchingRows = [];
    for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
      if (normalizeAdminHeader_(values[rowIndex][idColumn]) === normalizedId) matchingRows.push(rowIndex + 1);
    }
    if (!matchingRows.length) throw new Error(`Transaksi ${transactionId} tidak ditemukan di sheet "${sheetName}". Muat ulang data.`);
    if (matchingRows.length > 1) throw new Error(`ID ${transactionId} muncul lebih dari sekali di sheet "${sheetName}"; aplikasi tidak disimpan.`);

    let applicationColumn = headers.findIndex(header => ['APLIKASIPENGIRIM', 'APLIKASIKIRIM'].includes(header));
    if (applicationColumn < 0) {
      applicationColumn = sheet.getLastColumn();
      sheet.getRange(1, applicationColumn + 1).setValue('APLIKASI PENGIRIM');
    }

    const applicationCell = sheet.getRange(matchingRows[0], applicationColumn + 1);
    applicationCell.setNumberFormat('@');
    if (selectedApplication) applicationCell.setValue(selectedApplication.name);
    else applicationCell.clearContent();
    SpreadsheetApp.flush();
    return { source: requestedSource, id: String(transactionId), application: selectedApplication ? selectedApplication.name : '' };
  } finally {
    lock.releaseLock();
  }
}

function readAdminTransferAppSettings_() {
  const serialized = PropertiesService.getScriptProperties().getProperty(ADMIN_TRANSFER_APP_SETTINGS_PROPERTY);
  if (!serialized) return DEFAULT_ADMIN_TRANSFER_APPS_.map(application => ({ ...application }));
  let applications;
  try {
    applications = JSON.parse(serialized);
  } catch (error) {
    console.error('Pengaturan aplikasi admin tersimpan dalam format yang tidak valid:', error);
    throw new Error('Pengaturan aplikasi tersimpan tidak dapat dibaca. Hubungi administrator.');
  }
  if (!Array.isArray(applications)) throw new Error('Format pengaturan aplikasi tersimpan tidak valid.');
  return applications;
}

function saveProductOrder(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('Data order tidak valid.');
  }

  const idTransaksi = String(data.id_transaksi || '').trim();
  const tanggal = String(data.tanggal || '').trim();
  const nomor = String(data.nomor || '').trim();
  const produk = String(data.produk || '').trim();
  if (!idTransaksi || !nomor || !produk) {
    throw new Error('ID transaksi, nomor/ID game, dan produk wajib diisi.');
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('ARSIP');
  if (!sheet) throw new Error('Sheet "ARSIP" tidak ditemukan.');

  const hargaAsli = Number(data.harga_asli);
  const totalTransfer = Number(data.total_transfer);
  if (!Number.isFinite(hargaAsli) || !Number.isFinite(totalTransfer)) {
    throw new Error('Nominal order tidak valid.');
  }

  const rowData = [
    idTransaksi,
    tanggal || new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' }),
    nomor,
    produk,
    hargaAsli,
    totalTransfer,
    'proses'
  ];

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Sheet sedang menerima transaksi lain. Coba lagi sebentar.');
  try {
    const requestedId = idTransaksi.trim().toUpperCase();
    const transactionSheets = ['ARSIP', 'Transfer'];
    const duplicateFound = transactionSheets.some(sheetName => {
      const transactionSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
      if (!transactionSheet || transactionSheet.getLastRow() <= 1) return false;

      const ids = transactionSheet
        .getRange(2, 1, transactionSheet.getLastRow() - 1, 1)
        .getDisplayValues();
      return ids.some(row => String(row[0] || '').trim().toUpperCase() === requestedId);
    });
    if (duplicateFound) {
      throw new Error(`ID transaksi ${idTransaksi} sudah pernah digunakan. Order duplikat tidak disimpan.`);
    }

    sheet.appendRow(rowData);
    SpreadsheetApp.flush();
    console.log(`Order tersimpan di ARSIP: ${idTransaksi}`);
    return { status: 'sukses', id_transaksi: idTransaksi };
  } finally {
    lock.releaseLock();
  }
}

function saveAdminTokenNumber(token, transactionId, serialNumber) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');

  const normalizedId = normalizeAdminHeader_(transactionId);
  if (!normalizedId) throw new Error('ID transaksi wajib diisi.');
  const serial = String(serialNumber == null ? '' : serialNumber).trim();
  if (serial && !/^[0-9 -]+$/.test(serial)) {
    throw new Error('Nomor token hanya boleh berisi angka, spasi, dan tanda hubung.');
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('ARSIP');
  if (!sheet) throw new Error('Sheet "ARSIP" tidak ditemukan.');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Sheet sedang diperbarui. Tunggu sebentar lalu coba lagi.');
  try {
    const values = sheet.getDataRange().getDisplayValues();
    if (!values.length) throw new Error('Sheet "ARSIP" kosong.');

    const headers = values[0].map(normalizeAdminHeader_);
    const idColumn = headers.findIndex(header => ['IDTRANSAKSI', 'IDTRX', 'ID'].includes(header));
    if (idColumn < 0) throw new Error('Kolom ID transaksi tidak ditemukan pada sheet "ARSIP".');

    const matchingRows = [];
    for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
      if (normalizeAdminHeader_(values[rowIndex][idColumn]) === normalizedId) matchingRows.push(rowIndex + 1);
    }
    if (!matchingRows.length) throw new Error(`Transaksi ${transactionId} tidak ditemukan di sheet "ARSIP". Muat ulang data.`);
    if (matchingRows.length > 1) throw new Error(`ID ${transactionId} muncul lebih dari sekali di sheet "ARSIP"; nomor token tidak disimpan.`);

    const serialHeaders = ['SERIALNUMBER', 'NOMORTOKEN', 'ANGKATOKEN', 'TOKEN', 'SN'];
    const serialColumn = 8;
    const serialHeader = headers[serialColumn] || '';
    if (serialHeader && !serialHeaders.includes(serialHeader)) {
      throw new Error(`Kolom I sheet "ARSIP" harus menjadi kolom nomor token; header saat ini "${values[0][serialColumn]}".`);
    }
    if (!serialHeader) sheet.getRange(1, serialColumn + 1).setValue('SERIAL NUMBER');

    const serialCell = sheet.getRange(matchingRows[0], serialColumn + 1);
    serialCell.setNumberFormat('@');
    if (serial) serialCell.setValue(serial);
    else serialCell.clearContent();
    SpreadsheetApp.flush();
    return { id: String(transactionId), serial };
  } finally {
    lock.releaseLock();
  }
}

function updateAdminTransactionStatus(token, source, transactionId, status, deviceLocalDateTime, failureDescription) {
  if (!readAdminSession_(token)) throw new Error('Sesi admin tidak valid atau telah kedaluwarsa.');

  const requestedSource = String(source || '').trim().toUpperCase();
  if (requestedSource !== 'ARSIP' && requestedSource !== 'TRANSFER') {
    throw new Error('Sumber transaksi untuk perubahan status tidak dikenal.');
  }

  const normalizedStatus = String(status || '').trim().toUpperCase();
  const sheetStatus = {
    PROSES: 'PROSES',
    SUKSES: 'SUKSES',
    GAGAL: 'GAGAL',
    REFUND: 'REFUND'
  }[normalizedStatus];
  if (!sheetStatus) {
    throw new Error('Status transaksi tidak valid.');
  }
  const normalizedFailureDescription = String(failureDescription || '').trim();
  if (normalizedFailureDescription.length > 500) {
    throw new Error('Keterangan gagal maksimal 500 karakter.');
  }

  const normalizedId = normalizeAdminHeader_(transactionId);
  if (!normalizedId) throw new Error('ID transaksi wajib diisi.');

  const sheetName = adminSheetName_(requestedSource);
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet) throw new Error(`Sheet "${sheetName}" tidak ditemukan.`);

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('Sheet sedang diperbarui. Tunggu sebentar lalu coba lagi.');
  try {
    const values = sheet.getDataRange().getDisplayValues();
    if (!values.length) throw new Error(`Sheet "${sheetName}" kosong.`);

    const headers = values[0].map(normalizeAdminHeader_);
    const idColumn = headers.findIndex(header => ['IDTRANSAKSI', 'IDTRX', 'ID'].includes(header));
    const statusColumn = headers.findIndex(header => ['STATUS', 'STATUSTRANSAKSI'].includes(header));
    if (idColumn < 0) throw new Error(`Kolom ID transaksi tidak ditemukan pada sheet "${sheetName}".`);
    if (statusColumn < 0) throw new Error(`Kolom status tidak ditemukan pada sheet "${sheetName}".`);
    const webStatusColumn = requestedSource === 'ARSIP' ? 6 : 9;
    if (statusColumn !== webStatusColumn) {
      throw new Error(`Kolom status sheet "${sheetName}" harus berada di kolom ${requestedSource === 'ARSIP' ? 'G' : 'J'} agar sesuai dengan pembacaan status di web.`);
    }

    const matchingRows = [];
    for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
      if (normalizeAdminHeader_(values[rowIndex][idColumn]) === normalizedId) matchingRows.push(rowIndex + 1);
    }
    if (!matchingRows.length) throw new Error(`Transaksi ${transactionId} tidak ditemukan di sheet "${sheetName}". Muat ulang data.`);
    if (matchingRows.length > 1) throw new Error(`ID ${transactionId} muncul lebih dari sekali di sheet "${sheetName}"; status tidak diubah untuk menghindari salah transaksi.`);

    const rowNumber = matchingRows[0];
    if (normalizedStatus === 'GAGAL') {
      let failureDescriptionColumn = headers.indexOf('KETERANGANGAGAL');
      if (failureDescriptionColumn < 0) {
        failureDescriptionColumn = sheet.getLastColumn();
        sheet.getRange(1, failureDescriptionColumn + 1).setValue('KETERANGAN GAGAL');
      }
      const failureDescriptionCell = sheet.getRange(rowNumber, failureDescriptionColumn + 1);
      failureDescriptionCell.setNumberFormat('@');
      failureDescriptionCell.setValue(normalizedFailureDescription);
    }

    const previousStatus = String(values[rowNumber - 1][statusColumn] || '').trim().toUpperCase();
    const shouldSaveSuccessTime = normalizedStatus === 'SUKSES' && !/SUKSES|LUNAS|BERHASIL/.test(previousStatus);
    let successTime = '';
    if (shouldSaveSuccessTime) {
      successTime = String(deviceLocalDateTime || '').trim();
      const timeParts = successTime.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})(?: (?:WIB|WITA|WIT|(?:GMT|UTC)(?:[+-]\d{1,2}(?::\d{2})?)?|[A-Z]{2,5}))?$/);
      if (!timeParts) throw new Error('Waktu lokal perangkat tidak valid. Muat ulang panel admin lalu coba lagi.');
      const [, dayText, monthText, yearText, hourText, minuteText, secondText] = timeParts;
      const day = Number(dayText);
      const month = Number(monthText);
      const year = Number(yearText);
      const hour = Number(hourText);
      const minute = Number(minuteText);
      const second = Number(secondText);
      const lastDay = month >= 1 && month <= 12 ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 0;
      if (year < 1000 || day < 1 || day > lastDay || hour > 23 || minute > 59 || second > 59) {
        throw new Error('Waktu lokal perangkat tidak valid. Muat ulang panel admin lalu coba lagi.');
      }
    }

    const statusCell = sheet.getRange(rowNumber, statusColumn + 1);
    statusCell.setValue(adminSheetStatusValue_(statusCell, sheetStatus, previousStatus));
    if (shouldSaveSuccessTime) {
      let successTimeColumn = headers.indexOf('WAKTUSUKSES');
      if (successTimeColumn < 0) {
        successTimeColumn = sheet.getLastColumn();
        sheet.getRange(1, successTimeColumn + 1).setValue('WAKTU SUKSES');
      }
      sheet.getRange(rowNumber, successTimeColumn + 1).setValue(successTime);
    }
    SpreadsheetApp.flush();
    return { source: requestedSource, id: String(transactionId), status: normalizedStatus };
  } finally {
    lock.releaseLock();
  }
}

function adminSheetName_(source) {
  const sheetNames = { ARSIP: 'ARSIP', TRANSFER: 'Transfer', PLN: PropertiesService.getScriptProperties().getProperty('ADMIN_SHEET_PLN') || 'NAMA PLN' };
  return sheetNames[source] || '';
}

function normalizeAdminHeader_(value) {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function adminSheetStatusValue_(statusCell, normalizedStatus, previousStatus) {
  const validation = statusCell.getDataValidation();
  if (validation) {
    const criteriaType = validation.getCriteriaType();
    const criteriaValues = validation.getCriteriaValues();
    let allowedValues = [];

    if (criteriaType === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) {
      allowedValues = criteriaValues[0] || [];
    } else if (criteriaType === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE && criteriaValues[0]) {
      allowedValues = criteriaValues[0].getDisplayValues().flat();
    }

    if (allowedValues.length) {
      const matchingValue = allowedValues.find(value => normalizeAdminHeader_(value) === normalizedStatus);
      if (matchingValue !== undefined) return matchingValue;
      throw new Error(`Status ${normalizedStatus} tidak tersedia pada pilihan validasi sel.`);
    }
  }

  return previousStatus && previousStatus === previousStatus.toLowerCase()
    ? normalizedStatus.toLowerCase()
    : normalizedStatus;
}

function readAdminSession_(token) {
  const sessionToken = String(token || '');
  if (!/^[0-9a-f-]{36}$/i.test(sessionToken)) return null;
  const properties = PropertiesService.getScriptProperties();
  const key = ADMIN_SESSION_PREFIX + sessionToken;
  const serialized = properties.getProperty(key);
  if (!serialized) return null;

  let session;
  try {
    session = JSON.parse(serialized);
  } catch (error) {
    console.error('Sesi admin tersimpan dalam format yang tidak valid:', error);
    properties.deleteProperty(key);
    return null;
  }
  if (!session.expiresAt || Number(session.expiresAt) <= Date.now()) {
    properties.deleteProperty(key);
    return null;
  }

  session.expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
  properties.setProperty(key, JSON.stringify(session));
  return session;
}

function removeExpiredAdminSessions_(properties, now) {
  const stored = properties.getProperties();
  Object.keys(stored).forEach(key => {
    if (!key.startsWith(ADMIN_SESSION_PREFIX)) return;
    try {
      const session = JSON.parse(stored[key]);
      if (!session.expiresAt || Number(session.expiresAt) <= now) properties.deleteProperty(key);
    } catch (error) {
      console.error('Menghapus sesi admin tersimpan yang tidak valid:', error);
      properties.deleteProperty(key);
    }
  });
}

function csvEscape_(value) {
  const text = String(value == null ? '' : value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sha256Hex_(value) {
  return Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    value,
    Utilities.Charset.UTF_8
  ).map(byte => (byte & 0xff).toString(16).padStart(2, '0')).join('');
}
