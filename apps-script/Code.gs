/**
 * mathyo tyres stock count – Google Sheet backend
 * Paste this into the LIVE - Stock Count sheet: Extensions > Apps Script.
 * Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
 * The team PIN lives in the "Settings" tab, cell B2.
 */
const STOCK_TAB = 'Stock Count';
const SETTINGS_TAB = 'Settings';
const COLS = 11; // A Location ... J Counted at, K Key

function doGet() {
  return out({ ok: true, app: 'mathyo stock count' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad request' }); }

  const ss = SpreadsheetApp.getActive();
  const pin = String(ss.getSheetByName(SETTINGS_TAB).getRange('B2').getValue()).trim();
  if (!pin || String(req.pin || '').trim() !== pin) return out({ ok: false, error: 'bad pin' });

  const sh = ss.getSheetByName(STOCK_TAB);
  if (req.action === 'list') return out({ ok: true, rows: readAll(sh) });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const key = String(req.key || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!key) return out({ ok: false, error: 'no key' });
    const row = findRow(sh, key);

    if (req.action === 'save') {
      const d = req.row || {};
      const vals = [
        txt(d.loc), txt(d.zone), txt(d.cat), txt(d.product), txt(d.ref), txt(d.variant), txt(d.vref),
        Math.max(0, Math.floor(Number(d.qty) || 0)), txt(d.by), new Date(d.at || Date.now()), key
      ];
      if (row) sh.getRange(row, 1, 1, COLS).setValues([vals]);
      else sh.appendRow(vals);
      return out({ ok: true });
    }
    if (req.action === 'delete') {
      if (row) sh.deleteRow(row);
      return out({ ok: true });
    }
    return out({ ok: false, error: 'unknown action' });
  } finally {
    lock.releaseLock();
  }
}

function readAll(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, COLS).getValues()
    .filter(v => v[10])
    .map(v => ({
      loc: String(v[0]), zone: String(v[1]), cat: String(v[2]), product: String(v[3]), ref: String(v[4]),
      variant: String(v[5]), vref: String(v[6]), qty: Number(v[7]) || 0, by: String(v[8]),
      at: v[9] instanceof Date ? v[9].toISOString() : String(v[9]),
      key: String(v[10]),
      isNew: (String(v[2]).match(/\((NEW[^)]*)\)/) || [])[1] || ''
    }));
}

function findRow(sh, key) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const keys = sh.getRange(2, COLS, last - 1, 1).getValues();
  for (let i = 0; i < keys.length; i++) if (String(keys[i][0]) === key) return i + 2;
  return 0;
}

// Plain text only; stops anything typed from being read as a formula.
function txt(v) {
  const s = String(v == null ? '' : v).slice(0, 200);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
