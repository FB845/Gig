import { Color, Icon, LaunchType, MenuBarExtra, launchCommand, open, openExtensionPreferences } from "@raycast/api";
import { DOW, dowOf, md, money0, PLATFORM_NAME } from "./lib/format";
import { appUrl, useGig } from "./lib/gig";
import { away, summarize } from "./lib/summary";

// The mountain glyph (black for a light menu bar, white for a dark one).
const GLYPH = { source: { light: "menubar-icon.png", dark: "menubar-icon@dark.png" } };

/* eslint-disable @typescript-eslint/no-explicit-any */
const go = (name: string, launchContext?: Record<string, unknown>) =>
  launchCommand({ name, type: LaunchType.UserInitiated, ...(launchContext ? { context: launchContext } : {}) });

export default function Command() {
  const { store, loading, error, refresh, lastSync } = useGig();

  if (error || !store) {
    return (
      <MenuBarExtra icon={GLYPH} title="Summit" isLoading={loading} tooltip="Summit">
        <MenuBarExtra.Item icon={Icon.Warning} title={error || "Add your connection key"} />
        <MenuBarExtra.Item title="Open Preferences…" onAction={openExtensionPreferences} />
        <MenuBarExtra.Item title="Retry" icon={Icon.ArrowClockwise} onAction={refresh} />
      </MenuBarExtra>
    );
  }

  const s = summarize(store);
  const title = s.wk.met ? `✓ ${money0(s.wk.earned)}` : `${money0(s.wk.earned)} / ${money0(s.wk.goal)}`;
  const synced = lastSync ? new Date(lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "never";
  const goalIcon = (g: any) => (g.met || g.projMet ? Icon.CheckCircle : Icon.Circle);

  return (
    <MenuBarExtra
      icon={s.wk.met ? { ...GLYPH, tintColor: Color.Green } : GLYPH}
      title={title}
      isLoading={loading}
      tooltip={`Summit: ${money0(s.wk.earned)} of ${money0(s.wk.goal)} this week`}
    >
      <MenuBarExtra.Section title="This week">
        <MenuBarExtra.Item title={`${money0(s.wk.earned)} of ${money0(s.wk.goal)}`} subtitle={s.wk.planned > 0 ? `${money0(s.wk.planned)} planned` : undefined} icon={Icon.BarChart} onAction={() => go("week")} />
        <MenuBarExtra.Item title={s.weekLine} icon={goalIcon(s.wk)} onAction={() => go("week")} />
        <MenuBarExtra.Item title={`Today ${money0(s.earned)}`} subtitle={s.plannedToday > 0 ? `${money0(s.plannedToday)} planned` : undefined} icon={Icon.Coins} onAction={() => go("today")} />
      </MenuBarExtra.Section>

      <MenuBarExtra.Section title="This month">
        <MenuBarExtra.Item title={`${money0(s.mo.earned)} of ${money0(s.mo.goal)}`} subtitle={s.mo.planned > 0 ? `${money0(s.mo.planned)} planned` : undefined} icon={Icon.Calendar} onAction={() => go("today")} />
        <MenuBarExtra.Item title={s.monthLine} icon={goalIcon(s.mo)} onAction={() => go("today")} />
      </MenuBarExtra.Section>

      {s.savings.length ? (
        <MenuBarExtra.Section title="Savings">
          {s.savings.map((g: any) => (
            <MenuBarExtra.Item key={g.id} icon={Icon.Flag} title={g.name} subtitle={`${money0(g.saved)} of ${money0(g.target)}`} onAction={() => open(appUrl("goals"))} />
          ))}
        </MenuBarExtra.Section>
      ) : null}

      {s.milestones.length ? (
        <MenuBarExtra.Section title="Milestones">
          {s.milestones.slice(0, 3).map((m: any) => (
            <MenuBarExtra.Item key={m.id} icon={Icon.Circle} title={`${md(m.date)} ${m.title}`} subtitle={away(m.date, s.today)} onAction={() => open(appUrl("goals"))} />
          ))}
        </MenuBarExtra.Section>
      ) : null}

      {s.upcoming.length ? (
        <MenuBarExtra.Section title="Coming up">
          {s.upcoming.slice(0, 3).map((p: any) => (
            <MenuBarExtra.Item
              key={p.id}
              icon={Icon.Clock}
              title={`${p.date === s.today ? "Today" : DOW[dowOf(p.date)]} ${p.startTime ? `${p.startTime}–${p.endTime}` : "anytime"}, ${p.platform === "income" ? p.source || "Income" : PLATFORM_NAME[p.platform]}`}
              subtitle={`est ${money0(p.estimate)}`}
              onAction={() => (p.date === s.today ? go("log-shift", { planId: p.id }) : go("week"))}
            />
          ))}
        </MenuBarExtra.Section>
      ) : null}

      <MenuBarExtra.Section>
        <MenuBarExtra.Item title="Log Income or Shift…" icon={Icon.Plus} onAction={() => go("log-shift")} />
        <MenuBarExtra.Item title="Plan Block…" icon={Icon.Calendar} onAction={() => go("plan-block")} />
        <MenuBarExtra.Item title="Week Plan" icon={Icon.List} onAction={() => go("week")} />
        <MenuBarExtra.Item title="Open Planning Desk" icon={Icon.Globe} onAction={() => open(appUrl("desk"))} />
        <MenuBarExtra.Item title={`Refresh (synced ${synced})`} icon={Icon.ArrowClockwise} onAction={refresh} />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
