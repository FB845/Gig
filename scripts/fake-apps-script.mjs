// Just enough of Google Apps Script to run calendar/summit-calendar.js in Node.
// `fetch(url, options)` must be synchronous and return { status, body }.
import vm from 'node:vm';

// Clock time in a zone → Date, the way Utilities.parseDate does it.
function zoned(str, tz) {
  const [d, t] = str.split(' ');
  const utc = Date.parse(`${d}T${t}:00Z`);
  const offset = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  return new Date(utc - offset(utc - offset(utc)));
}

export function appsScript(code, { fetch, tz = 'America/Los_Angeles', now = Date.now() }) {
  const world = { calendars: new Map(), props: new Map(), triggers: [], log: [], writes: 0, locked: false };
  const makeEvent = (cal, title, start, end, opts = {}) => {
    const tags = {};
    const ev = {
      title, start, end, description: opts.description || '',
      getTag: (k) => tags[k] ?? null, setTag: (k, v) => { tags[k] = v; return ev; },
      getStartTime: () => new Date(ev.start), getEndTime: () => new Date(ev.end),
      getTitle: () => ev.title, getDescription: () => ev.description,
      setTime: (s, e) => { ev.start = s; ev.end = e; world.writes++; return ev; },
      setTitle: (t) => { ev.title = t; world.writes++; return ev; },
      setDescription: (t) => { ev.description = t; world.writes++; return ev; },
      deleteEvent: () => { cal.events = cal.events.filter((x) => x !== ev); world.writes++; },
    };
    cal.events.push(ev);
    world.writes++;
    return ev;
  };
  const makeCalendar = (name) => {
    const cal = {
      id: `cal${world.calendars.size}@test`, name, events: [],
      getId: () => cal.id, getName: () => name, getTimeZone: () => tz,
      getEvents: (a, b) => cal.events.filter((e) => e.start < b && e.end > a),
      createEvent: (...args) => makeEvent(cal, ...args),
    };
    world.calendars.set(cal.id, cal);
    return cal;
  };
  const main = makeCalendar('Main');
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(world.now); } static now() { return world.now; } }
  world.now = now;
  const ctx = vm.createContext({
    Date: FakeDate,
    console: { log: (m) => world.log.push(m) },
    CalendarApp: { getDefaultCalendar: () => main, getCalendarById: (id) => world.calendars.get(id) || null, createCalendar: makeCalendar },
    LockService: { getScriptLock: () => ({ tryLock: () => !world.locked, releaseLock: () => {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => world.props.get(k) ?? null, setProperty: (k, v) => world.props.set(k, v) }) },
    ScriptApp: {
      getProjectTriggers: () => [...world.triggers],
      deleteTrigger: (t) => { world.triggers = world.triggers.filter((x) => x !== t); },
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (n) => ({ create: () => world.triggers.push({ minutes: n, getHandlerFunction: () => fn }) }) }) }),
    },
    UrlFetchApp: { fetch: (url, o) => { const r = fetch(url, o); return { getResponseCode: () => r.status, getContentText: () => r.body }; } },
    Utilities: {
      formatDate: (d, zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(d),
      parseDate: (s, zone) => zoned(s, zone),
      base64DecodeWebSafe: (s) => { if (s.length % 4) throw new Error('Could not decode string.'); return Buffer.from(s, 'base64url'); },
      newBlob: (b) => ({ getDataAsString: () => Buffer.from(b).toString('utf8') }),
    },
  });
  vm.runInContext(code, ctx);
  const summit = () => world.calendars.get(world.props.get('calendarId'));
  return { world, main, summit, run: (fn) => vm.runInContext(`${fn}()`, ctx) };
}
