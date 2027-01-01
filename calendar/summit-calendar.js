// Summit → Google Calendar.
//
// A Google Apps Script that lives in your own Google account. Every 10 minutes
// it copies the blocks you've planned in Summit to a calendar called "Summit".
// One way only: change a block in Summit and the calendar follows. An event you
// move or rename in Google Calendar goes back to what Summit says, and your
// other calendars are never touched.
//
// Set up: in the app, Settings → Google Calendar → Copy script (that fills in
// your key). Paste it into a new project at script.google.com, then run `setup`.
// To stop, run `stop`. The key signs in as you, so don't share this project.
const KEY = 'PASTE_YOUR_KEY';

const CALENDAR = 'Summit';
const DAYS_BACK = 14;    // how far back changes still reach the calendar
const DAYS_AHEAD = 180;
const MAX_CHANGES = 80;  // per run; anything left goes in the next one
const NAMES = { flex: 'Amazon Flex', doordash: 'DoorDash', other: 'Gig shift' };

function setup() {
  stop();
  sync(); // first, so a wrong key shows up here
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(10).create();
  console.log('Done. Your planned blocks are in the "' + CALENDAR + '" calendar and update every 10 minutes.');
}

function stop() {
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (t.getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(t);
  });
}

function sync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // the last run is still going
  try {
    const tz = CalendarApp.getDefaultCalendar().getTimeZone();
    const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    const from = addDays(today, -DAYS_BACK);
    const to = addDays(today, DAYS_AHEAD);
    // Read the plans before touching the calendar: if that fails, nothing changes.
    const wanted = {};
    readPlans(from, to).forEach((p) => { wanted[p.id] = toEvent(p, tz); });
    const r = apply(getCalendar(), wanted, at(from, '00:00', tz), at(to, '00:00', tz));
    console.log(r.added + ' added, ' + r.changed + ' changed, ' + r.removed + ' removed');
  } finally {
    lock.releaseLock();
  }
}

// Make the calendar match `wanted` ({ planId: { title, start, end, description } }).
// Events carry their plan's id in a tag; events without one are left alone.
function apply(cal, wanted, from, to) {
  const r = { added: 0, changed: 0, removed: 0 };
  const room = () => r.added + r.changed + r.removed < MAX_CHANGES;
  const seen = {};
  cal.getEvents(from, to).forEach((ev) => {
    const id = ev.getTag('summitPlan');
    // An overnight block that began before the window isn't in `wanted`.
    if (!id || ev.getStartTime() < from) return;
    const w = seen[id] ? null : wanted[id];
    if (!w) { if (room()) { ev.deleteEvent(); r.removed++; } return; }
    seen[id] = true;
    const moved = +ev.getStartTime() !== +w.start || +ev.getEndTime() !== +w.end;
    const renamed = ev.getTitle() !== w.title;
    const described = ev.getDescription() !== w.description;
    if (!(moved || renamed || described) || !room()) return;
    if (moved) ev.setTime(w.start, w.end);
    if (renamed) ev.setTitle(w.title);
    if (described) ev.setDescription(w.description);
    r.changed++;
  });
  Object.keys(wanted).forEach((id) => {
    if (seen[id] || !room()) return;
    const w = wanted[id];
    cal.createEvent(w.title, w.start, w.end, { description: w.description }).setTag('summitPlan', id);
    r.added++;
  });
  return r;
}

function toEvent(p, tz) {
  const name = p.platform === 'income' ? p.source || 'Work' : NAMES[p.platform] || NAMES.other;
  const overnight = p.endTime <= p.startTime;
  return {
    title: name + (p.tag ? ', ' + p.tag : ''),
    start: at(p.date, p.startTime, tz),
    end: at(overnight ? addDays(p.date, 1) : p.date, p.endTime, tz),
    description: [
      p.estimate ? 'Expected pay $' + Number(p.estimate).toFixed(2) : '',
      String(p.note || '').trim(),
      'Planned in Summit. Change it there.',
    ].filter(Boolean).join('\n'),
  };
}

// The "Summit" calendar, created the first time (or again if you delete it).
function getCalendar() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('calendarId');
  const found = id && CalendarApp.getCalendarById(id);
  if (found) return found;
  const made = CalendarApp.createCalendar(CALENDAR);
  props.setProperty('calendarId', made.getId());
  return made;
}

// ---- Summit's data (Firestore over REST, as you) ----

function readPlans(from, to) {
  const key = readKey();
  const token = fetchJSON('https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(key.k), {
    method: 'post',
    payload: { grant_type: 'refresh_token', refresh_token: key.r },
  }, 'Summit didn’t accept the key. Copy the script again from the app: Settings → Google Calendar.');
  const field = (op, value) => ({ fieldFilter: { field: { fieldPath: 'data.date' }, op, value: { stringValue: value } } });
  const rows = fetchJSON('https://firestore.googleapis.com/v1/projects/' + key.p + '/databases/(default)/documents/users/' + token.user_id + ':runQuery', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token.id_token },
    payload: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'records' }],
      where: { compositeFilter: { op: 'AND', filters: [field('GREATER_THAN_OR_EQUAL', from), field('LESS_THAN', to)] } },
    } }),
  }, 'Couldn’t read your plans from Summit.');
  return rows
    .filter((row) => row.document)
    .map((row) => plain(row.document.fields))
    .filter((r) => r.col === 'plans' && !r.deleted && r.data)
    .map((r) => r.data)
    // A block needs both times to have a place on the calendar. Logged blocks
    // stay as a record; ones you marked "didn't work it" go.
    .filter((p) => p.startTime && p.endTime && !p.skipped);
}

function readKey() {
  const raw = KEY.trim();
  if (raw.indexOf('gt1.') !== 0) throw new Error('No key yet. Copy the script from the app: Settings → Google Calendar.');
  const b64 = raw.slice(4);
  const padded = b64 + '==='.slice((b64.length + 3) % 4);
  return JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString());
}

function fetchJSON(url, options, problem) {
  const res = UrlFetchApp.fetch(url, Object.assign({ muteHttpExceptions: true }, options));
  if (res.getResponseCode() !== 200) throw new Error(problem + ' (' + res.getResponseCode() + ')');
  return JSON.parse(res.getContentText());
}

// Firestore's typed values → plain ones (only the types a plan uses).
function plain(fields) {
  const out = {};
  Object.keys(fields || {}).forEach((k) => {
    const v = fields[k];
    if ('mapValue' in v) out[k] = plain(v.mapValue.fields);
    else if ('integerValue' in v) out[k] = Number(v.integerValue);
    else if ('doubleValue' in v) out[k] = Number(v.doubleValue);
    else if ('booleanValue' in v) out[k] = v.booleanValue;
    else if ('stringValue' in v) out[k] = v.stringValue;
    else out[k] = null;
  });
  return out;
}

// ---- dates ----

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Your clock time on that day, in your calendar's time zone.
function at(iso, hhmm, tz) {
  return Utilities.parseDate(iso + ' ' + hhmm, tz, 'yyyy-MM-dd HH:mm');
}
