// Render every command with seeded data (no Raycast needed) and check the output.
import { renderToString } from "react-dom/server";
import { store } from "../src/lib/cloud.js";
import MenuBar from "../src/menu-bar";
import Today from "../src/today";
import Week from "../src/week";
import LogShift from "../src/log-shift";
import PlanBlock from "../src/plan-block";

/* eslint-disable @typescript-eslint/no-explicit-any */
const key = "gt1." + Buffer.from(JSON.stringify({ v: 1, k: "demo-key", p: "demo-gig", r: "refresh", e: "me@example.com" })).toString("base64url");
(globalThis as any).__prefs = { connectionKey: key, appUrl: "https://fb845.github.io/Gig/" };

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return store.isoDate(d); };
store.clearAll();
for (let n = -28; n < 0; n++) {
  store.addShift({ platform: "doordash", date: day(n), startTime: "17:00", endTime: "21:00", hours: 4, gross: 120, miles: 30, mpg: 25 });
  store.addShift({ platform: "flex", date: day(n), startTime: "06:00", endTime: "09:30", hours: 3.5, gross: 90, tag: "Express" });
}
store.addShift({ platform: "flex", date: day(0), startTime: "06:00", endTime: "09:30", hours: 3.5, gross: 96, tag: "Rapid Express" });
store.addIncome({ date: day(0), source: "Studio", amount: 164 });
const p1 = store.addPlan({ date: day(0), platform: "doordash", startTime: "22:00", endTime: "23:30", estimate: 45 });
store.addPlan({ date: day(1), platform: "flex", startTime: "08:00", endTime: "11:30", tag: "Express", estimate: 88 });
store.addPlan({ date: day(2), platform: "income", source: "Studio", estimate: 200 });

const g1 = store.addSaving({ name: "Big fund", target: 5000, by: day(300) });
store.addDeposit({ goalId: g1.id, date: day(0), amount: 1250 });
store.addMilestone({ date: day(12), title: "Send the forms", group: "Paperwork" });
store.addMilestone({ date: day(-2), title: "Already handled", group: "Paperwork", done: true });
const goals = store.weeklyGoalStats();
const usd = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

let fails = 0;
const check = (name: string, html: string, needles: (string | RegExp)[]) => {
  const miss = needles.filter((n) => (typeof n === "string" ? !html.includes(n) : !n.test(html)));
  console.log(`${miss.length ? "  ✗" : "  ✓"} ${name}${miss.length ? " — missing " + miss.join(", ") : ""}`);
  if (miss.length) fails++;
};
const render = (name: string, el: any) => {
  try { return renderToString(el); } catch (e: any) { console.log(`  ✗ ${name} threw: ${e.stack || e}`); fails++; return ""; }
};

const mb = render("menu bar", <MenuBar />);
const title = goals.met ? `✓ ${usd(goals.earned)}` : `${usd(goals.earned)} / ${usd(goals.goal)}`;
check("menu bar: the week against its goal, month, savings, next milestone, actions", mb, [`data-title="${title}"`, "This week", "This month", "Today $260", "Big fund", "$1,250 of $5,000", "Send the forms", "in 12 days", "Coming up", "Log Income or Shift…", "Open Planning Desk"]);
const td = render("today", <Today />);
check("where I stand: today, week, month, savings, milestones", td, ["$260.00", "22:00–23:30", "This week: earned", "This month: earned", `of ${usd(goals.goal)}`, "Big fund", "a month to make", "Send the forms", "Mark Done"]);
if (/Already handled/.test(mb + td)) { console.log("  ✗ a finished milestone is still listed"); fails++; }
const wk = render("week", <Week />);
check("week: goal row, day sections with blocks", wk, ["Weekly goal", ", today", "06:00–09:30", "Logged", "Planned"]);
if (/Fill the gap|past shifts/.test(wk)) { console.log("  ✗ week still suggests open slots"); fails++; }
if (/350|[\u3040-\u30ff\u4e00-\u9fff]/.test((mb + td + wk).replace(/\$[\d,]+/g, ""))) { console.log("  ✗ leftovers from the old design"); fails++; }
const ls = render("log shift", <LogShift launchContext={{ planId: p1.id }} />);
check("log shift (from a plan): prefilled form", ls, ["Log Planned Block", 'data-value="doordash"', 'data-value="22:00"', "est $45", "Base pay"]);
const pb = render("plan block", <PlanBlock launchContext={{ date: day(1), start: "17:00", end: "21:00", platform: "doordash" }} />);
check("plan block (DoorDash): no estimate from history + week line", pb, ["Optional.", "This week"]);
if (/from your DoorDash history|Suggested/.test(pb)) { console.log("  ✗ plan block (DoorDash) still suggests an estimate"); fails++; }
const pf = render("plan block flex", <PlanBlock launchContext={{ date: day(1), start: "09:00", end: "12:30", platform: "flex" }} />);
check("plan block (Flex): $92.75 at the standard $26.50/hr", pf, ["$92.75 at the Flex standard $26.50/hr"]);
const bad = (globalThis as any).__prefs;
console.log(fails ? `\nRAYCAST RENDER: ${fails} FAILED` : "\nRAYCAST RENDER: ALL PASSED ✓");
process.exit(fails ? 1 : 0);
void bad;
