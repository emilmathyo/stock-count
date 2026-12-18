/**
 * mathyo tyres stock count – Google Sheet backend
 * Works from any Apps Script project: it opens the LIVE - Stock Count sheet by its ID.
 * Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
 *
 * Users tab:  A Name | B PIN (4 digits) | C Locations (comma separated: Al Quoz, DIP) | D Active (Yes/No)
 * Every save and delete is written to the Activity Log tab under the user's name.
 *
 * The team sees and can delete only the counts saved today (Dubai time). All days stay in the sheet.
 *
 * Login: the PIN is sent once. The phone then gets a session pass that works until midnight (Dubai time),
 * so the PIN is never stored on the phone. Changing a PIN or setting Active to No blocks the person at once.
 *
 * Optional, makes the app answer faster: Triggers (clock icon) > Add trigger > keepWarm > Time-driven > Every 10 minutes.
 */
// The stock sheet, opened by ID so this script works wherever it lives (and after the sheet is moved).
const SHEET_ID = '1wYw5ZGmlKcV8fbXvN0JA6eQzMk5pdNB659lEdXBHbJg';
const STOCK_TAB = 'Stock Count';
const USERS_TAB = 'Users';
const LOG_TAB = 'Activity Log';
const COLS = 11; // A Location ... J Counted at, K Key

function doGet() {
  return out({ ok: true, app: 'mathyo stock count' });
}

function doPost(e) {
  try {
    return handle(e);
  } catch (err) {
    return out({ ok: false, error: 'server: ' + (err && err.message ? err.message : err) });
  }
}

function handle(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad request' }); }

  const cache = CacheService.getScriptCache();
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sh = ss.getSheetByName(STOCK_TAB);
  let user;

  if (req.action === 'login') {
    const fails = Number(cache.get('fails') || 0);
    if (fails >= 50) return out({ ok: false, error: 'locked' });
    user = findUser(ss, req.pin);
    if (!user) {
      cache.put('fails', String(fails + 1), 900); // 50 wrong PINs in 15 min pauses logins for 15 min
      return out({ ok: false, error: 'bad pin' });
    }
    const token = Utilities.getUuid() + Utilities.getUuid();
    const exp = nextMidnightDubai();
    PropertiesService.getScriptProperties().setProperty('s_' + token, JSON.stringify({ name: user.name, pin: user.pin, exp: exp }));
    cleanSessions();
    return out({ ok: true, token: token, exp: exp, user: pub(user), rows: readAll(sh, user) });
  }

  user = fromSession(ss, req.token);
  if (!user) return out({ ok: false, error: 'bad session' });

  if (req.action === 'logout') {
    PropertiesService.getScriptProperties().deleteProperty('s_' + String(req.token));
    return out({ ok: true });
  }
  if (req.action === 'list') return out({ ok: true, user: pub(user), rows: readAll(sh, user) });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const key = String(req.key || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!key) return out({ ok: false, error: 'no key' });
    const row = findRow(sh, key);
    const old = row ? sh.getRange(row, 1, 1, COLS).getValues()[0] : null;

    if (req.action === 'save') {
      const d = req.row || {};
      const loc = String(d.loc || '');
      if (user.locations.indexOf(loc) < 0) return out({ ok: false, error: 'not allowed' });
      if (old && user.locations.indexOf(String(old[0])) < 0) return out({ ok: false, error: 'not allowed' });
      const qty = Math.max(0, Math.floor(Number(d.qty) || 0));
      const vals = [
        txt(loc), txt(d.zone), txt(d.cat), txt(d.product), txt(d.ref), txt(d.variant), txt(d.vref),
        qty, user.name, new Date(), key
      ];
      if (row) sh.getRange(row, 1, 1, COLS).setValues([vals]);
      else sh.appendRow(vals);
      log(ss, user.name, old ? 'Updated' : 'Added', vals, old ? old[7] : '', qty);
      return out({ ok: true });
    }

    if (req.action === 'delete') {
      if (!row) return out({ ok: true });
      if (user.locations.indexOf(String(old[0])) < 0) return out({ ok: false, error: 'not allowed' });
      if (dubaiDay(old[9]) !== dubaiDay(new Date())) return out({ ok: false, error: 'not allowed' }); // only today's counts can be deleted
      sh.deleteRow(row);
      log(ss, user.name, 'Deleted', old, old[7], '');
      return out({ ok: true });
    }
    return out({ ok: false, error: 'unknown action' });
  } finally {
    lock.releaseLock();
  }
}

function users(ss) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('users');
  if (hit) return JSON.parse(hit);
  const sh = ss.getSheetByName(USERS_TAB);
  const last = sh.getLastRow();
  const list = last < 2 ? [] : sh.getRange(2, 1, last - 1, 4).getValues()
    .filter(r => String(r[0]).trim() && String(r[3]).trim().toLowerCase() !== 'no')
    .map(r => ({
      name: String(r[0]).trim(),
      pin: String(r[1]).trim().padStart(4, '0'),
      locations: String(r[2]).split(',').map(x => x.trim()).filter(Boolean)
    }));
  cache.put('users', JSON.stringify(list), 60); // re-read the Users tab at most once a minute
  return list;
}

function findUser(ss, pin) {
  const p = String(pin == null ? '' : pin).trim();
  if (!/^\d{4}$/.test(p)) return null;
  return users(ss).find(u => u.pin === p) || null;
}

// A session only works while the person is still Active and still has the same PIN.
function fromSession(ss, token) {
  const t = String(token || '');
  if (!/^[0-9a-f-]{40,100}$/.test(t)) return null;
  const raw = PropertiesService.getScriptProperties().getProperty('s_' + t);
  if (!raw) return null;
  const s = JSON.parse(raw);
  if (Date.now() > s.exp) { PropertiesService.getScriptProperties().deleteProperty('s_' + t); return null; }
  return users(ss).find(u => u.name === s.name && u.pin === s.pin) || null;
}

function dubaiDay(d) {
  if (!(d instanceof Date)) d = new Date(d);
  if (isNaN(d)) return '';
  return Utilities.formatDate(d, 'Asia/Dubai', 'yyyy-MM-dd');
}

function pub(u) { return { name: u.name, locations: u.locations }; }

function nextMidnightDubai() {
  const day = 86400000, dubai = 4 * 3600000;
  return (Math.floor((Date.now() + dubai) / day) + 1) * day - dubai;
}

function cleanSessions() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  const now = Date.now();
  Object.keys(all).forEach(k => {
    if (k.indexOf('s_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}

// Run by an optional time trigger so the script is already awake when someone opens the app.
function keepWarm() {
  users(SpreadsheetApp.openById(SHEET_ID));
}

function readAll(sh, user) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const today = dubaiDay(new Date());
  return sh.getRange(2, 1, last - 1, COLS).getValues()
    .filter(v => v[10] && user.locations.indexOf(String(v[0])) >= 0 && dubaiDay(v[9]) === today) // team sees only today's counts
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

// When | User | Action | Location | Zone | Product | Year | Variant Reference | Old Qty | New Qty
function log(ss, name, action, v, oldQty, newQty) {
  ss.getSheetByName(LOG_TAB).appendRow([new Date(), name, action, v[0], v[1], v[3], v[5], v[6], oldQty, newQty]);
}

// Plain text only; stops anything typed from being read as a formula.
function txt(v) {
  const s = String(v == null ? '' : v).slice(0, 200);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
