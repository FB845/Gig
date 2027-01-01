# Summit

A private income tracker that runs as a **Progressive Web App**: everything you
earn, weekly and monthly goals, savings goals and milestones, on your phone and
your desktop. It started as Gig Tracker, and all the gig tools are still here for
**Amazon Flex**, **DoorDash** and other driving work.

No accounts, no server and no subscription. Your data stays in your browser
unless you switch on cloud sync with your own Firebase project.

## What it does

**Goals**

- A **weekly** and a **monthly** income goal ($1,000 and $4,300 unless you change
  them in Goals). There is no daily goal, because income is uneven.
- All income counts: gig shifts and anything else you log.
- Home draws the month as **a climb**: the flag is the goal, the mountain's edge
  is an even pace, the solid route is what you've earned and the dashed part is
  what you've planned.
- Reach a goal early and the rest of that week or month is **days off**. Work
  anyway and that income **rolls over**, lowering the next goal. Falling short
  never raises it.
- Goals count from January 1, 2027. Income from before that stays in your records
  and trends.

**Savings goals and milestones**

- Savings goals with a target and an optional date: what's set aside, what's left
  and what each month needs to bring. Log money in or out as it moves.
- Milestones with a date and a group, in a list you check off. The next one shows
  on Home, and a late one stays on top until it's done.
- **Add several** takes a pasted list, one line each:

  ```
  2027-03-15 | Work | Send the proposal
  save | Rainy day | 3000 | 2027-08-01
  ```

  Pasting an edited list again updates what's there and adds the rest.

**Logging**

- One form for gig shifts and other income (a flat amount, or a rate and hours).
- Time as a duration or start and finish, overnight included.
- Flex block presets, block types, and how much of the scheduled block you used.
- Fuel worked out from miles, MPG and your fuel price, and logged as an expense.
- Expenses by category.

**Planning**

- Plan blocks and expected income. Flex blocks are estimated at the standard
  $26.50/hr. Plans never count as income until you log them.
- When a planned block has started and isn't logged, the app asks: log it, later,
  or didn't work it.
- **Plan desk** (desktop): a week you plan with the mouse. Drag to add, move and
  resize. Keys: N new, ←/→ week, Del delete, ⌘D duplicate, ⌘Z undo.
- **Google Calendar**: planned blocks with a start and finish time show up in a
  "Summit" calendar, updated every 10 minutes. One way, from the app to Google.
  Needs cloud sync. Set it up once in Settings → Google Calendar.

**Trends and tax**

- Weekly net, income and expenses by month, gig pay per hour, shifts by weekday,
  and Flex pay by block type. Pay per hour, mile and delivery are gig only.
- Tax set-aside, and a yearly summary with CSV export and print. It's an estimate,
  not tax advice.
- **Weekly summary by Claude**: add your Anthropic API key in Settings, then tap
  Generate in Trends. It sends that week's totals and never your notes, income
  source names, savings goals or milestones. The key stays in that browser.

Trips recorded by the old GPS tracking stay in your data, your backups and the
mileage totals of the shifts they were logged with.

## Use it

### Option A — GitHub Pages (recommended, free)
This repo includes a workflow that publishes the app to GitHub Pages on every
push to the default branch.

1. In your repo: **Settings → Pages → Build and deployment → Source: GitHub
   Actions**.
2. Push to the default branch (or merge this branch). The **Deploy to Pages**
   workflow builds and publishes it.
3. Open the published URL on your phone.

### Option B — any static host
It's plain static files. Drag the folder into **Netlify Drop**, **Vercel**,
**Cloudflare Pages**, or serve it yourself. A service worker + `manifest` require
**HTTPS** (or `localhost`) to install as a PWA.

### Option C — run locally
```bash
npm start        # serves at http://localhost:8080 (python3 http.server)
# then open http://localhost:8080
```

## Install to your phone (use it like an app)

- **iPhone (Safari):** open the site → tap **Share** → **Add to Home Screen**.
- **Android (Chrome):** open the site → menu → **Install app** (or the in-app
  Install button in Settings).

Once installed it launches full-screen and works offline.

**Updates:** when a new version is deployed, the app detects it and shows a
"New version available — Refresh" banner. Tap **Refresh** to update on the spot;
nothing reloads out from under you until you do.

## Your data

By default everything is stored **locally in your browser** (`localStorage`) —
private, no account, no server. That also means:

- **Back up regularly.** Settings → **Export backup (JSON)**. Clearing your
  browser data (or deleting the installed app) erases the local copy.
- Restore anytime with Settings → **Restore from backup** (merge or replace).

## Cloud sync (optional) — plan on desktop, log on your phone

Cloud sync is **opt-in**; the app works fully on-device without it. It uses
**your own free Firebase project** (the free Spark plan is plenty), so your data
stays in an account you control.

### One-time setup (~10 minutes)

1. At **console.firebase.google.com**, create a project (Analytics not needed),
   then **Add app → Web** and copy the `firebaseConfig` object.
2. **Build → Authentication → Sign-in method**: enable **Google** (and
   **Email/Password** too if you'd like a fallback). Under **Settings →
   Authorized domains**, add the site's domain (e.g. `fb845.github.io`).
3. **Build → Firestore Database**: create a database (production mode), then
   paste the rules from [`firebase/firestore.rules`](firebase/firestore.rules)
   into the **Rules** tab and **Publish**. They let each signed-in user read and
   write only their own records.
4. Put the config in the app (this repo already ships one, for the
   `gig-tracker-c0ad8` project) — either:
   - **Built in (recommended):** paste it into `js/firebase-config.js`
     (`export const FIREBASE_CONFIG = { … }`) and deploy. These values are
     public identifiers, not secrets; the rules and authorized domains protect
     your data. Every device then just shows **Sign in with Google**.
   - **Per device:** leave that file as is and paste the config into
     **Settings → Cloud sync** on each device.
5. **Settings → Cloud sync → Sign in with Google** on each device. Use the same
   sign-in method everywhere (if Google's popup can't open in the iPhone
   home-screen app, use **Use email instead** on *every* device).

### How it works

- **One document per record** at `users/{uid}/records/{type}~{id}`: each shift,
  plan, expense, income entry and the settings sync on their own, so
  planning on desktop while logging on your phone merges cleanly. Only changed
  records are uploaded.
- **Savings goals, money set aside and milestones** live in their own collection,
  `users/{uid}/summit/…`, so an older copy of the app that doesn't know about
  them can't touch them.
- **Deletes sync too** (a small "deleted" marker stays in the cloud so the record
  doesn't come back from another device).
- **Conflicts:** if both devices edit the *same* record before syncing, the last
  one to sync wins. Different records never conflict.
- **First sign-in on a device** merges what's on it with what's in the cloud:
  nothing is lost, and the cloud's settings are kept (a new phone won't reset
  your desktop's fuel price or MPG).
- **Offline:** changes queue on the device and upload when you're back online;
  live updates arrive from your other devices within a second or two.
- **Cheap:** each device only downloads records changed since it last synced.
- Erase all data / restore from a backup while signed in applies to every
  synced device.

The two-device behaviour (live updates, simultaneous edits, deletes, offline
merge, settings, the security rules, Google sign-in) is tested against the
Firebase emulators: `node scripts/sync-test.mjs` (needs `firebase-tools` and
Java; see the script header).

## Raycast (Mac menu bar)

`raycast/` puts this week's income against your goal in the menu bar, with the
month, savings goals, milestones and your next blocks, plus commands to log income
and plan blocks. It runs the app's own `store.js`, so the numbers always match.
Set-up: [raycast/README.md](raycast/README.md).

## Claude connection

`mcp/` is a small **read-only** MCP server that lets Claude Desktop, Cowork and
Claude Code look at your live data: "where am I on this week's goal?", "write my
weekly summary". Set-up: [mcp/README.md](mcp/README.md).

`mcp/bridge.mjs` keeps milestone check-offs in step with another dashboard, for a
scheduled job to run.

## Project layout

```
index.html              app shell (Home, Goals, Log, Trends, Settings, Plan desk)
css/app.css             styles, light and dark
js/store.js             data model and all the maths (goals, rates, tax, plans)
js/summit.js            the climb on Home, savings goals, milestones
js/app.js               the rest of the UI
js/charts.js            SVG charts, no dependencies
js/desk.js              desktop plan desk
js/time24.js            24-hour time fields
js/claude.js            Claude layer: API key, ask(), plugin list
js/plugins/             Claude plugins (weekly-summary.js)
js/sync.js              optional Firebase cloud sync
js/firebase-config.js   your Firebase web config (null = paste it in Settings)
firebase/               Firestore security rules and emulator config
fonts/                  Archivo and IBM Plex Sans, with their licences
icons/                  summit.svg and glyph.svg, turned into PNGs by `npm run icons`
calendar/               Apps Script that exports planned blocks to Google Calendar
sw.js                   offline service worker
raycast/                Raycast extension
mcp/                    read-only MCP server for Claude, and bridge.mjs
scripts/                tests, screenshots, icon generator
```

## Development

```bash
npm test                      # headless run through the whole app
node scripts/sync-test.mjs    # two devices against the Firebase emulators
npm run shots                 # pictures of every screen with made-up data
npm run icons                 # icons/summit.svg → app and Raycast icons
node scripts/calendar-test.mjs  # the Google Calendar export
cd raycast && npm test        # every Raycast command
cd mcp && npm test            # the Claude connection and the bridge
```

The tests use `playwright-core` with Chromium; install it with
`npm install --no-save playwright-core` if needed, and set `CHROMIUM` if your
browser isn't found.

---

Built as a personal tool. Not affiliated with Amazon or DoorDash.

**Fonts:** Archivo and IBM Plex Sans are used under the SIL Open Font License 1.1
(see `fonts/`).
