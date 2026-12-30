import { DOW, dowOf, money0, nowHHMM } from "./format";
import type { Store } from "./gig";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Everything the menu bar and This Week views show, from the app's own maths. */
export function summarize(store: Store) {
  const today: string = store.todayISO();
  const earned: number = store.dailyIncome(today);
  const plannedToday: number = store.trajectory(today, today)[0].planned;
  const wk = store.weeklyGoalStats();
  const mo = store.monthlyGoalStats();
  const now = nowHHMM();
  const upcoming = store
    .getPlans()
    .filter((p: any) => store.planOpen(p) && (p.date > today || (p.date === today && (!p.endTime || p.endTime > now))))
    .slice(0, 5);
  const todaysPlans = store.getPlans().filter((p: any) => p.date === today);
  const savings: any[] = store.getSavings();
  // Everything still open, oldest first, so a late one stays on top.
  const milestones: any[] = store.getMilestones().filter((m: any) => !m.done && m.date);
  const line = (g: any) =>
    g.met
      ? `Goal met${g.daysOff ? `, ${g.daysOff} day${g.daysOff === 1 ? "" : "s"} off left` : ""}`
      : g.projMet
        ? `Your plan gets there ${g.kind === "month" ? `on the ${Number(g.projMetOn.slice(8))}${ordinal(Number(g.projMetOn.slice(8)))}` : DOW[dowOf(g.projMetOn)]}`
        : `${money0(g.shortfall)} still to plan`;
  return { today, earned, plannedToday, wk, mo, upcoming, todaysPlans, savings, milestones, weekLine: line(wk), monthLine: line(mo) };
}

const ordinal = (n: number) => (n > 10 && n < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");

/** "today", "tomorrow", "in 12 days", "3 days late" */
export function away(iso: string, today: string) {
  const n = Math.round((new Date(iso + "T00:00:00").getTime() - new Date(today + "T00:00:00").getTime()) / 86400000);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return n < 0 ? `${-n} day${n === -1 ? "" : "s"} late` : `in ${n} days`;
}
