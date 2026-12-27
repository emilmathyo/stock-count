/**
 * mathyo tyres stock count – Google Sheet backend
 * Works from any Apps Script project: it opens the LIVE - Stock Count sheet by its ID.
 * Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
 *
 * Users tab:  A Name | B PIN (4 digits) | C Locations (Al Quoz, DIP) | D Active (Yes/No) | E Role (Manager/Counter) | F Email
 *
 * Managers do not count: they start and close waves, follow progress, and can finish or reopen a zone.
 * When a wave is closed, the report is emailed (with a CSV file) to every email in Users column F whose Locations
 * include that shop or are empty. A row with only a name and an email (no PIN) just receives reports and cannot log in.
 *
 * Count waves:
 *  - A Manager starts a wave for a shop. With no open wave, nobody can count in that shop.
 *  - Zones are counted one at a time: Start zone > count > Zone finished. A finished zone is locked;
 *    only a Manager can reopen it. Saves are only accepted into the zone that is open.
 *  - Closing a wave writes a report tab ("Report AQ-2027-01-05") with every zone and every count,
 *    plus empty "Odoo qty at zone finish" cells to compare against Odoo.
 *
 * The team sees the counts of the open wave only, and can change or delete counts in the zone that is open.
 * Anyone at the shop can reopen a finished zone while the wave is open, to fix it, then finish it again.
 * Every wave stays in the sheet.
 * Every save, delete and zone step is written to the Activity Log under the person's name.
 *
 * Checks tab (made by the script): the app checks every finished zone for likely mistakes (size not in the list,
 * new tyres, a year in the name, very big numbers, old years). Sachin fixes them or taps "It is correct";
 * Geema sees the same list. Each confirmation is one row: Wave | Location | Zone | Check | Product | Confirmed by | At.
 *
 * Added Products tab (made by the script): a tyre or battery the team adds in the app, or a new year for a tyre,
 * is written here once. Every phone then finds it in search like any other product.
 * Columns: Type | Product | Reference | Brand | Size | Load/Speed or Ah | Model | Years | Added by | Added at | Shop | Office
 * Office column: write "Added" once it is in the Product Master, or "Remove" to take a wrong one out of the app.
 *
 * Login: the PIN (4–6 digits) is sent once. 10 wrong PINs in 30 minutes pause logins for 30 minutes and email an alert. The phone then gets a session pass that works until midnight (Dubai time),
 * so the PIN is never stored on the phone. Changing a PIN or setting Active to No blocks the person at once.
 *
 * Optional, makes the app answer faster: Triggers (clock icon) > Add trigger > keepWarm > Time-driven > Every 10 minutes.
 */
// The stock sheet, opened by ID so this script works wherever it lives (and after the sheet is moved).
const SHEET_ID = '1wYw5ZGmlKcV8fbXvN0JA6eQzMk5pdNB659lEdXBHbJg';
const STOCK_TAB = 'Stock Count';
const USERS_TAB = 'Users';
const LOG_TAB = 'Activity Log';
const WAVES_TAB = 'Waves';
const ZONES_TAB = 'Zone Status';
const MAX_FAILS = 10; // wrong PINs in 30 minutes before logins pause
const CHECKS_TAB = 'Checks'; // flags on finished zones that someone confirmed (shared by the team and Geema)
const ADDED_TAB = 'Added Products'; // tyres and batteries the team added; the app shows them in search for everyone
const COLS = 12; // A Location ... J Counted at, K Key, L Wave
const KEY_COL = 11;
const SIX = ['Zone A', 'Zone B', 'Zone C - Lower', 'Zone C - Upper', 'Zone D - Lower', 'Zone D - Upper'];
const ZONES = { 'Al Quoz': SIX, 'DIP': ['Zone A'] };
const LOC_CODE = { 'Al Quoz': 'AQ', 'DIP': 'DIP' };
const BATTERY_ZONES = { 'Al Quoz': ['Zone D - Lower'] }; // batteries are only stored here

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
    // Guessing protection: 10 wrong PINs within 30 minutes pause all logins for 30 minutes,
    // and the report emails get an alert once per pause.
    const fails = Number(cache.get('fails') || 0);
    if (fails >= MAX_FAILS) return out({ ok: false, error: 'locked' });
    user = findUser(ss, req.pin);
    if (!user) {
      cache.put('fails', String(fails + 1), 1800);
      if (fails + 1 >= MAX_FAILS && !cache.get('alerted')) {
        cache.put('alerted', '1', 1800);
        try { lockAlert(ss); } catch (err) {}
      }
      return out({ ok: false, error: 'bad pin' });
    }
    const token = Utilities.getUuid() + Utilities.getUuid();
    const exp = nextMidnightDubai();
    PropertiesService.getScriptProperties().setProperty('s_' + token, JSON.stringify({ name: user.name, pin: user.pin, exp: exp }));
    cleanSessions();
    return out(Object.assign({ ok: true, token: token, exp: exp }, snapshot(ss, sh, user)));
  }

  user = fromSession(ss, req.token);
  if (!user) return out({ ok: false, error: 'bad session' });

  if (req.action === 'logout') {
    PropertiesService.getScriptProperties().deleteProperty('s_' + String(req.token));
    endPass(ss, String(req.token));
    return out({ ok: true });
  }
  if (req.action === 'list') return out(Object.assign({ ok: true }, snapshot(ss, sh, user)));

  const loc = String(req.loc || (req.row && req.row.loc) || '');
  if (user.locations.indexOf(loc) < 0 || !ZONES[loc]) return out({ ok: false, error: 'not allowed' });
  const manager = user.role === 'Manager';

  // Interactive report for Managers: one wave (open or closed) with every zone and every counted item.
  if (req.action === 'dashboard') {
    if (!manager) return out({ ok: false, error: 'not allowed' });
    return out(Object.assign({ ok: true }, dashboardData(ss, sh, loc)));
  }
  // Wave dashboard for Managers: one wave in full, the wave before it (per product) and every wave's totals.
  if (req.action === 'wdash') {
    if (!manager) return out({ ok: false, error: 'not allowed' });
    return out(Object.assign({ ok: true }, waveDash(ss, sh, loc, String(req.wave || ''))));
  }
  if (req.action === 'report') {
    if (!manager) return out({ ok: false, error: 'not allowed' });
    return out(Object.assign({ ok: true }, reportData(ss, sh, loc, String(req.wave || ''))));
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const wave = openWave(ss, loc);

    if (req.action === 'startWave') {
      if (!manager) return out({ ok: false, error: 'not allowed' });
      if (wave) return out({ ok: false, error: 'A count is already open at ' + loc });
      const id = newWaveId(ss, loc);
      ss.getSheetByName(WAVES_TAB).appendRow([id, loc, 'Open', user.name, new Date(), '', '', '']);
      logStep(ss, user.name, 'Wave started', loc, '', id);
      return out(Object.assign({ ok: true }, snapshot(ss, sh, user)));
    }

    if (!wave) return out({ ok: false, error: 'No count is open at ' + loc });
    const zones = zoneRows(ss, wave.id, loc);
    const counting = zones.find(z => z.status === 'Counting');

    if (req.action === 'closeWave') {
      if (!manager) return out({ ok: false, error: 'not allowed' });
      if (counting) return out({ ok: false, error: counting.zone + ' is still being counted. Finish it first.' });
      const report = writeReport(ss, sh, wave, loc, user.name);
      ss.getSheetByName(WAVES_TAB).getRange(wave.row, 3, 1, 7).setValues([['Closed', wave.startedBy, wave.startedAt, user.name, new Date(), report.name, report.url]]);
      logStep(ss, user.name, 'Wave closed', loc, '', wave.id);
      const sent = mailReport(ss, report, loc);
      return out(Object.assign({ ok: true, report: report.name, emailed: sent }, snapshot(ss, sh, user)));
    }

    // Someone confirms a flag is fine (ok:true) or takes the confirmation back (ok:false).
    if (req.action === 'check') {
      const sig = String(req.sig || '').slice(0, 300);
      if (!sig) return out({ ok: false, error: 'missing check' });
      const cs = checksTab(ss);
      const last = cs.getLastRow();
      const vals = last > 1 ? cs.getRange(2, 1, last - 1, 4).getValues() : [];
      let found = 0;
      for (let i = 0; i < vals.length; i++) if (String(vals[i][0]) === wave.id && String(vals[i][3]) === sig) { found = i + 2; break; }
      if (req.ok && !found) cs.appendRow([wave.id, loc, txt(req.zone), sig, txt(req.product), user.name, new Date()]);
      if (!req.ok && found) cs.deleteRow(found);
      return out(Object.assign({ ok: true }, snapshot(ss, sh, user)));
    }

    if (req.action === 'startZone' || req.action === 'finishZone' || req.action === 'reopenZone') {
      const zone = String(req.zone || '');
      if (ZONES[loc].indexOf(zone) < 0) return out({ ok: false, error: 'Unknown zone' });
      const z = zones.find(r => r.zone === zone);
      const zs = ss.getSheetByName(ZONES_TAB);

      if (req.action === 'startZone') {
        if (manager) return out({ ok: false, error: 'Managers do not count. A counter starts the zone.' });
        if (counting) return out({ ok: false, error: counting.zone + ' is still being counted. Finish it first.' });
        if (z && z.status === 'Finished') return out({ ok: false, error: zone + ' is already finished.' });
        zs.appendRow([wave.id, loc, zone, 'Counting', user.name, new Date(), '', '', '', '']);
        logStep(ss, user.name, 'Zone started', loc, zone, wave.id);
      } else if (req.action === 'finishZone') {
        if (!z || z.status !== 'Counting') return out({ ok: false, error: zone + ' is not being counted.' });
        const t = zoneTotals(sh, wave.id, loc, zone);
        zs.getRange(z.row, 4, 1, 7).setValues([['Finished', z.startedBy, z.startedAt, user.name, new Date(), t.items, t.units]]);
        logStep(ss, user.name, 'Zone finished', loc, zone, wave.id);
      } else {
        if (!z || z.status !== 'Finished') return out({ ok: false, error: zone + ' is not finished.' });
        if (counting) return out({ ok: false, error: counting.zone + ' is still being counted. Finish it first.' });
        zs.getRange(z.row, 4, 1, 7).setValues([['Counting', z.startedBy, z.startedAt, '', '', '', '']]);
        logStep(ss, user.name, 'Zone reopened', loc, zone, wave.id);
      }
      return out(Object.assign({ ok: true }, snapshot(ss, sh, user)));
    }

    const key = String(req.key || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!key) return out({ ok: false, error: 'no key' });
    const row = findRow(sh, key);
    const old = row ? sh.getRange(row, 1, 1, COLS).getValues()[0] : null;

    if (manager) return out({ ok: false, error: 'Managers do not count.' });

    if (req.action === 'save') {
      const d = req.row || {};
      const zone = String(d.zone || '');
      if (!counting || counting.zone !== zone) return out({ ok: false, error: 'zone closed' });
      if (String(d.cat || '').indexOf('Battery') === 0 && (BATTERY_ZONES[loc] || []).indexOf(zone) < 0) return out({ ok: false, error: 'Batteries are only counted in Al Quoz, Zone D - Lower.' });
      if (old && (String(old[0]) !== loc || String(old[11]) !== wave.id)) return out({ ok: false, error: 'not allowed' });
      const qty = Math.max(0, Math.floor(Number(d.qty) || 0));
      const vals = [
        txt(loc), txt(zone), txt(d.cat), txt(d.product), txt(d.ref), txt(d.variant), txt(d.vref),
        qty, user.name, new Date(), key, wave.id
      ];
      if (row) sh.getRange(row, 1, 1, COLS).setValues([vals]);
      else sh.appendRow(vals);
      if (d.isNew) rememberProduct(ss, d, user.name, loc);
      log(ss, user.name, old ? 'Updated' : 'Added', vals, old ? old[7] : '', qty);
      return out({ ok: true });
    }

    if (req.action === 'delete') {
      if (!row) return out({ ok: true });
      if (String(old[0]) !== loc || String(old[11]) !== wave.id) return out({ ok: false, error: 'not allowed' });
      if (!counting || counting.zone !== String(old[1])) return out({ ok: false, error: 'zone closed' });
      sh.deleteRow(row);
      log(ss, user.name, 'Deleted', old, old[7], '');
      return out({ ok: true });
    }
    return out({ ok: false, error: 'unknown action' });
  } finally {
    lock.releaseLock();
  }
}

// What the phone needs: who is logged in, today's counts in open waves, and each shop's wave and zones.
function snapshot(ss, sh, user) {
  const waves = {};
  user.locations.forEach(loc => {
    const w = openWave(ss, loc);
    waves[loc] = w ? {
      id: w.id, startedBy: w.startedBy, startedAt: iso(w.startedAt),
      zones: zoneRows(ss, w.id, loc).map(z => ({
        zone: z.zone, status: z.status, startedBy: z.startedBy, startedAt: iso(z.startedAt),
        finishedBy: z.finishedBy, finishedAt: iso(z.finishedAt), items: z.items, units: z.units
      }))
    } : null;
  });
  const reports = {};
  if (user.role === 'Manager') user.locations.forEach(loc => { reports[loc] = lastReport(ss, loc); });
  return { user: pub(user), rows: readAll(sh, user, waves), waves: waves, reports: reports, added: readAdded(ss), checks: readChecks(ss, waves) };
}

function openWave(ss, loc) {
  const sh = ss.getSheetByName(WAVES_TAB);
  const last = sh.getLastRow();
  if (last < 2) return null;
  const v = sh.getRange(2, 1, last - 1, 8).getValues();
  for (let i = v.length - 1; i >= 0; i--) {
    if (String(v[i][1]) === loc && String(v[i][2]) === 'Open') {
      return { row: i + 2, id: String(v[i][0]), startedBy: String(v[i][3]), startedAt: v[i][4] };
    }
  }
  return null;
}

// Every wave of a shop with units and items per zone, newest first.
function waveDash(ss, sh, loc, waveId) {
  const sum = dashboardData(ss, sh, loc);          // all waves, newest first, with totals
  const r = reportData(ss, sh, loc, waveId);       // the chosen wave in full
  if (!r.wave) return { zones: sum.zones, waves: sum.waves, wave: null, zoneRows: [], items: [], prev: null };
  const i = sum.waves.findIndex(w => w.id === r.wave.id);
  const pw = i >= 0 ? sum.waves[i + 1] : null;     // the wave before it
  let prev = null;
  if (pw) {
    const pr = reportData(ss, sh, loc, pw.id), q = {};
    pr.items.forEach(it => { q[it.ref] = (q[it.ref] || 0) + it.qty; });
    prev = { id: pw.id, qty: q, units: pw.units };
  }
  return { zones: sum.zones, waves: sum.waves, wave: r.wave, zoneRows: r.zones, items: r.items, prev: prev };
}

function dashboardData(ss, sh, loc) {
  const ws = ss.getSheetByName(WAVES_TAB);
  const last = ws.getLastRow();
  const waves = last < 2 ? [] : ws.getRange(2, 1, last - 1, 9).getValues().filter(v => String(v[1]) === loc)
    .map(v => ({ id: String(v[0]), status: String(v[2]), startedBy: String(v[3]), startedAt: iso(v[4]), closedBy: String(v[5]), closedAt: iso(v[6]), zones: {}, units: 0, items: 0, done: 0 }));
  const byId = {};
  waves.forEach(w => { byId[w.id] = w; });
  const n = sh.getLastRow();
  if (n >= 2) sh.getRange(2, 1, n - 1, COLS).getValues().forEach(r => {
    const w = byId[String(r[11])];
    if (!w || String(r[0]) !== loc) return;
    const z = String(r[1]), q = Number(r[7]) || 0;
    w.zones[z] = w.zones[z] || { units: 0, items: 0, tyres: 0, batteries: 0 };
    w.zones[z].units += q; w.zones[z].items += 1;
    if (String(r[2]).indexOf('Battery') === 0) w.zones[z].batteries += q; else w.zones[z].tyres += q;
    w.units += q; w.items += 1;
  });
  const zs = ss.getSheetByName(ZONES_TAB), zl = zs.getLastRow();
  if (zl >= 2) zs.getRange(2, 1, zl - 1, 4).getValues().forEach(r => {
    const w = byId[String(r[0])];
    if (w && String(r[1]) === loc && String(r[3]) === 'Finished') w.done += 1;
  });
  return { zones: ZONES[loc], waves: waves.reverse() };
}

function reportData(ss, sh, loc, waveId) {
  const ws = ss.getSheetByName(WAVES_TAB);
  const last = ws.getLastRow();
  const all = last < 2 ? [] : ws.getRange(2, 1, last - 1, 9).getValues()
    .filter(v => String(v[1]) === loc)
    .map(v => ({ id: String(v[0]), status: String(v[2]), startedBy: String(v[3]), startedAt: iso(v[4]), closedBy: String(v[5]), closedAt: iso(v[6]), url: String(v[8]) }));
  if (!all.length) return { waves: [], wave: null, zones: [], items: [] };
  const wave = all.find(w => w.id === waveId) || all[all.length - 1];
  const zones = zoneRows(ss, wave.id, loc).map(z => ({ zone: z.zone, status: z.status, startedBy: z.startedBy, startedAt: iso(z.startedAt),
    finishedBy: z.finishedBy, finishedAt: iso(z.finishedAt) }));
  const n = sh.getLastRow();
  const items = n < 2 ? [] : sh.getRange(2, 1, n - 1, COLS).getValues()
    .filter(r => String(r[11]) === wave.id && String(r[0]) === loc)
    .map(r => ({ zone: String(r[1]), cat: String(r[2]), product: String(r[3]), ref: String(r[4]), variant: String(r[5]),
      vref: String(r[6]), qty: Number(r[7]) || 0, by: String(r[8]), at: iso(r[9]) }));
  return { waves: all.map(w => ({ id: w.id, status: w.status, closedAt: w.closedAt })).reverse(), wave: wave, zones: zones, items: items };
}

function lastReport(ss, loc) {
  const sh = ss.getSheetByName(WAVES_TAB);
  const last = sh.getLastRow();
  if (last < 2) return null;
  const v = sh.getRange(2, 1, last - 1, 9).getValues();
  for (let i = v.length - 1; i >= 0; i--) {
    if (String(v[i][1]) === loc && String(v[i][2]) === 'Closed') return { wave: String(v[i][0]), closedAt: iso(v[i][6]), name: String(v[i][7]), url: String(v[i][8]) };
  }
  return null;
}

function newWaveId(ss, loc) {
  const sh = ss.getSheetByName(WAVES_TAB);
  const last = sh.getLastRow();
  const ids = last < 2 ? [] : sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0]));
  const base = LOC_CODE[loc] + '-' + dubaiDay(new Date());
  let id = base, n = 2;
  while (ids.indexOf(id) >= 0) id = base + '-' + n++;
  return id;
}

function zoneRows(ss, waveId, loc) {
  const sh = ss.getSheetByName(ZONES_TAB);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 10).getValues()
    .map((v, i) => ({ row: i + 2, wave: String(v[0]), loc: String(v[1]), zone: String(v[2]), status: String(v[3]),
      startedBy: String(v[4]), startedAt: v[5], finishedBy: String(v[6]), finishedAt: v[7], items: v[8], units: v[9] }))
    .filter(z => z.wave === waveId && z.loc === loc);
}

function zoneTotals(sh, waveId, loc, zone) {
  const last = sh.getLastRow();
  if (last < 2) return { items: 0, units: 0 };
  const v = sh.getRange(2, 1, last - 1, COLS).getValues()
    .filter(r => String(r[11]) === waveId && String(r[0]) === loc && String(r[1]) === zone);
  return { items: v.length, units: v.reduce((s, r) => s + (Number(r[7]) || 0), 0) };
}

function writeReport(ss, sh, wave, loc, closedBy) {
  const name = 'Report ' + wave.id;
  const old = ss.getSheetByName(name);
  if (old) ss.deleteSheet(old);
  const rep = ss.insertSheet(name);
  const zones = zoneRows(ss, wave.id, loc);
  const last = sh.getLastRow();
  const counts = last < 2 ? [] : sh.getRange(2, 1, last - 1, COLS).getValues()
    .filter(r => String(r[11]) === wave.id && String(r[0]) === loc)
    .sort((a, b) => (ZONES[loc].indexOf(String(a[1])) - ZONES[loc].indexOf(String(b[1]))) || String(a[3]).localeCompare(String(b[3])));
  const fin = {};
  zones.forEach(z => { fin[z.zone] = z.finishedAt; });

  const lines = [];
  lines.push(['Stock count report: ' + loc + ', wave ' + wave.id]);
  lines.push(['Started by ' + wave.startedBy + ' on ' + stamp(wave.startedAt) + '. Closed by ' + closedBy + ' on ' + stamp(new Date()) + '.']);
  lines.push(['']);
  lines.push(['Zone', 'Status', 'Counted by', 'Started', 'Finished', 'Items', 'Units']);
  ZONES[loc].forEach(zn => {
    const z = zones.find(r => r.zone === zn);
    lines.push(z ? [zn, z.status, z.finishedBy || z.startedBy, stamp(z.startedAt), stamp(z.finishedAt), z.items, z.units]
               : [zn, 'Not counted', '', '', '', 0, 0]);
  });
  lines.push(['']);
  const head = lines.length + 1;
  lines.push(['Zone', 'Category', 'Product', 'Internal Reference', 'Year', 'Variant Reference', 'Counted Qty',
    'Counted by', 'Counted at', 'Zone finished at', 'Odoo qty at zone finish', 'Difference']);
  counts.forEach((r, i) => {
    const n = head + 1 + i;
    lines.push([r[1], r[2], r[3], r[4], String(r[5]), r[6], r[7], r[8], stamp(r[9]), stamp(fin[String(r[1])]), '',
      '=IF(K' + n + '="","",G' + n + '-K' + n + ')']);
  });
  const width = 12;
  rep.getRange(1, 1, lines.length, width).setValues(lines.map(r => r.concat(Array(width - r.length).fill(''))));
  rep.getRange(1, 1).setFontWeight('bold').setFontSize(13);
  rep.getRange(4, 1, 1, 7).setFontWeight('bold').setBackground('#000000').setFontColor('#ffffff');
  rep.getRange(head, 1, 1, width).setFontWeight('bold').setBackground('#000000').setFontColor('#ffffff');
  rep.setFrozenRows(0);
  return { name: name, url: 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/edit#gid=' + rep.getSheetId(), wave: wave.id, lines: lines, head: head };
}

// Emails the closed wave's report to the shop's Managers: zone summary in the mail, every counted item as a CSV file.
function mailReport(ss, report, loc) {
  const to = recipients(ss, loc);
  if (!to.length) return [];
  try {
    const L = report.lines, h = report.head;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const zones = L.slice(4, h - 2);
    const units = zones.reduce((s, r) => s + (Number(r[6]) || 0), 0), items = zones.reduce((s, r) => s + (Number(r[5]) || 0), 0);
    const table = '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:14px">' +
      '<tr>' + L[3].map(c => '<th style="background:#000;color:#fff;padding:6px 10px;text-align:left">' + esc(c) + '</th>').join('') + '</tr>' +
      zones.map(r => '<tr>' + r.slice(0, 7).map(c => '<td style="border-bottom:1px solid #ddd;padding:6px 10px">' + esc(c) + '</td>').join('') + '</tr>').join('') + '</table>';
    const csv = L.slice(h - 1).map(r => r.slice(0, 10).map(c => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\n');
    MailApp.sendEmail({
      to: to.join(','),
      subject: 'Stock count report: ' + loc + ', wave ' + report.wave,
      htmlBody: '<p style="font-family:Arial,sans-serif;font-size:15px"><b>' + esc(loc) + ', wave ' + esc(report.wave) + '</b><br>' +
        esc(L[1][0]) + '<br>' + items + ' items, ' + units + ' units counted.</p>' + table +
        '<p style="font-family:Arial,sans-serif;font-size:14px">Every counted item is in the attached file. ' +
        '<a href="' + report.url + '">Open the report in the sheet</a></p>',
      attachments: [Utilities.newBlob(csv, 'text/csv', report.name.replace(/\s+/g, '_') + '.csv')]
    });
    return to;
  } catch (e) {
    return [];
  }
}

// Who gets a shop's report: every row in Users with an email (column F) that is not set to Active = No,
// and whose Locations include the shop or are left empty (empty = all shops). A row may hold several emails, comma separated.
function lockAlert(ss) {
  const to = [];
  Object.keys(ZONES).forEach(l => recipients(ss, l).forEach(x => { if (to.indexOf(x) < 0) to.push(x); }));
  ss.getSheetByName(LOG_TAB).appendRow([new Date(), 'System', 'Logins paused: ' + MAX_FAILS + ' wrong PINs in 30 min', '', '', '', '', '', '', '', '']);
  if (!to.length) return;
  MailApp.sendEmail({
    to: to.join(','),
    subject: 'mathyo tyres stock app: logins paused after ' + MAX_FAILS + ' wrong PINs',
    body: 'Someone entered ' + MAX_FAILS + ' wrong PINs in the stock count app within 30 minutes (' +
      Utilities.formatDate(new Date(), 'Asia/Dubai', 'yyyy-MM-dd HH:mm') + ', Dubai time).\n\n' +
      'Logins are paused for 30 minutes. People already logged in can keep working.\n\n' +
      'If this was not your team mistyping, someone may be guessing PINs. Change the PINs in the Users tab of the stock sheet.'
  });
}

function recipients(ss, loc) {
  const sh = ss.getSheetByName(USERS_TAB);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const out = [];
  sh.getRange(2, 1, last - 1, 6).getValues().forEach(r => {
    if (String(r[3]).trim().toLowerCase() === 'no') return;
    const locs = String(r[2]).split(',').map(x => x.trim()).filter(Boolean);
    if (locs.length && locs.indexOf(loc) < 0) return;
    String(r[5]).split(/[,;\s]+/).map(x => x.trim()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).forEach(x => { if (out.indexOf(x) < 0) out.push(x); });
  });
  return out;
}

function users(ss) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('users');
  if (hit) return JSON.parse(hit);
  const sh = ss.getSheetByName(USERS_TAB);
  const last = sh.getLastRow();
  const list = last < 2 ? [] : sh.getRange(2, 1, last - 1, 6).getValues()
    .filter(r => String(r[0]).trim() && String(r[3]).trim().toLowerCase() !== 'no')
    .filter(r => /^\d{4,6}$|^h:[0-9a-f]{40}$/.test(String(r[1]).trim())) // a row without a PIN can never log in. h: is a hidden PIN, it opens nothing here
    .map(r => ({
      name: String(r[0]).trim(),
      pin: String(r[1]).trim().padStart(4, '0'),
      locations: String(r[2]).split(',').map(x => x.trim()).filter(Boolean),
      role: String(r[4]).trim().toLowerCase() === 'manager' ? 'Manager' : 'Counter',
      email: String(r[5] || '').trim()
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
  if (!raw) return fromPass(ss, t);
  const s = JSON.parse(raw);
  if (Date.now() > s.exp) { PropertiesService.getScriptProperties().deleteProperty('s_' + t); return null; }
  return users(ss).find(u => u.name === s.name && u.pin === s.pin) || null;
}

// A pass comes from the team page, after the PIN and the phone are checked there. The hidden tab Passes has only its hash.
function passHash(t) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'pass:' + t, Utilities.Charset.UTF_8).map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join(''); }
function fromPass(ss, t) {
  const h = passHash(t), cache = CacheService.getScriptCache(), hit = cache.get('ps_' + h);
  let p = hit ? JSON.parse(hit) : null;
  if (!p) {
    const tab = ss.getSheetByName('Passes'); if (!tab || tab.getLastRow() < 2) return null;
    const r = tab.getRange(2, 1, tab.getLastRow() - 1, 3).getValues().find(x => String(x[0]) === h); if (!r) return null;
    p = { name: String(r[1]), exp: Number(r[2]) }; cache.put('ps_' + h, JSON.stringify(p), 60); // a removed phone is out after one minute at most
  }
  if (!(Date.now() < p.exp)) return null;
  return users(ss).find(u => u.name === p.name) || null;
}
function endPass(ss, t) {
  const tab = ss.getSheetByName('Passes'), h = passHash(t); CacheService.getScriptCache().remove('ps_' + h); if (!tab || tab.getLastRow() < 2) return;
  const i = tab.getRange(2, 1, tab.getLastRow() - 1, 1).getValues().findIndex(x => String(x[0]) === h); if (i >= 0) tab.deleteRow(i + 2);
}

function dubaiDay(d) {
  if (!(d instanceof Date)) d = new Date(d);
  if (isNaN(d)) return '';
  return Utilities.formatDate(d, 'Asia/Dubai', 'yyyy-MM-dd');
}

function stamp(d) {
  if (!d) return '';
  if (!(d instanceof Date)) d = new Date(d);
  if (isNaN(d)) return '';
  return Utilities.formatDate(d, 'Asia/Dubai', 'yyyy-MM-dd HH:mm');
}

function iso(d) {
  if (!d) return '';
  if (!(d instanceof Date)) d = new Date(d);
  return isNaN(d) ? '' : d.toISOString();
}

function pub(u) { return { name: u.name, locations: u.locations, role: u.role }; }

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

// Counts of each shop's open wave (earlier waves are never sent to the phone).
function readAll(sh, user, waves) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, COLS).getValues()
    .filter(v => v[10] && user.locations.indexOf(String(v[0])) >= 0 && waves[String(v[0])] &&
      String(v[11]) === waves[String(v[0])].id)
    .map(v => ({
      loc: String(v[0]), zone: String(v[1]), cat: String(v[2]), product: String(v[3]), ref: String(v[4]),
      variant: String(v[5]), vref: String(v[6]), qty: Number(v[7]) || 0, by: String(v[8]),
      at: v[9] instanceof Date ? v[9].toISOString() : String(v[9]),
      key: String(v[10]), wave: String(v[11]),
      isNew: (String(v[2]).match(/\((NEW[^)]*)\)/) || [])[1] || ''
    }));
}

function checksTab(ss) {
  let sh = ss.getSheetByName(CHECKS_TAB);
  if (!sh) {
    sh = ss.insertSheet(CHECKS_TAB);
    sh.getRange(1, 1, 1, 7).setValues([['Wave', 'Location', 'Zone', 'Check', 'Product', 'Confirmed by', 'At']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// Confirmed checks of the open waves: { sig: 'Name · time' }
function readChecks(ss, waves) {
  const sh = ss.getSheetByName(CHECKS_TAB);
  if (!sh) return {};
  const last = sh.getLastRow();
  if (last < 2) return {};
  const open = {};
  Object.keys(waves).forEach(l => { if (waves[l]) open[waves[l].id] = 1; });
  const res = {};
  sh.getRange(2, 1, last - 1, 7).getValues().forEach(v => {
    if (open[String(v[0])]) res[String(v[3])] = String(v[5]);
  });
  return res;
}

// Added Products: one row per reference; a new year for a tyre is added to the Years cell.
function addedTab(ss) {
  let sh = ss.getSheetByName(ADDED_TAB);
  if (!sh) {
    sh = ss.insertSheet(ADDED_TAB);
    sh.getRange(1, 1, 1, 12).setValues([['Type', 'Product', 'Reference', 'Brand', 'Size', 'Load/Speed or Ah', 'Model', 'Years', 'Added by', 'Added at', 'Shop', 'Office']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function rememberProduct(ss, d, name, loc) {
  const m = d.meta || {};
  const battery = String(d.cat || '').indexOf('Battery') === 0;
  const ref = String(d.ref || '').slice(0, 80);
  if (!ref || !d.product) return;
  const year = battery ? '' : String(d.variant || '').replace(/\D/g, '').slice(0, 4);
  const sh = addedTab(ss);
  const last = sh.getLastRow();
  const refs = last > 1 ? sh.getRange(2, 3, last - 1, 1).getValues() : [];
  for (let i = 0; i < refs.length; i++) {
    if (String(refs[i][0]) !== ref) continue;
    if (!year) return;
    const cell = sh.getRange(i + 2, 8);
    const years = String(cell.getValues()[0][0] || '').split(/[,\s]+/).filter(Boolean);
    if (years.indexOf(year) < 0) { years.push(year); years.sort().reverse(); cell.setValues([[years.join(', ')]]); }
    return;
  }
  sh.appendRow([battery ? 'Battery' : 'Tyre', txt(d.product), txt(ref), txt(m.brand), txt(m.sz), txt(m.ls), txt(m.pattern), year, name, new Date(), loc, '']);
}

function readAdded(ss) {
  const sh = ss.getSheetByName(ADDED_TAB);
  if (!sh) return [];
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 12).getValues()
    .filter(v => v[2] && v[1] && !/^remove/i.test(String(v[11])))
    .map(v => ({
      c: String(v[0]).indexOf('Battery') === 0 ? 'B' : 'T', name: String(v[1]), ref: String(v[2]).replace(/^'/, ''),
      brand: String(v[3]).replace(/^'/, ''), sz: String(v[4]).replace(/^'/, ''), ls: String(v[5]).replace(/^'/, ''),
      pattern: String(v[6]).replace(/^'/, ''), years: String(v[7]).split(/[,\s]+/).filter(y => /^\d{4}$/.test(y))
    }));
}

function findRow(sh, key) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const keys = sh.getRange(2, KEY_COL, last - 1, 1).getValues();
  for (let i = 0; i < keys.length; i++) if (String(keys[i][0]) === key) return i + 2;
  return 0;
}

// When | User | Action | Location | Zone | Product | Year | Variant Reference | Old Qty | New Qty | Wave
function log(ss, name, action, v, oldQty, newQty) {
  ss.getSheetByName(LOG_TAB).appendRow([new Date(), name, action, v[0], v[1], v[3], v[5], v[6], oldQty, newQty, v[11] || '']);
}

function logStep(ss, name, action, loc, zone, waveId) {
  ss.getSheetByName(LOG_TAB).appendRow([new Date(), name, action, loc, zone, '', '', '', '', '', waveId]);
}

// Plain text only; stops anything typed from being read as a formula.
function txt(v) {
  const s = String(v == null ? '' : v).slice(0, 200);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
