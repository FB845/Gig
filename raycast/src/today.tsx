import { Action, ActionPanel, Color, Icon, List, Toast, showToast } from "@raycast/api";
import { LogShiftForm, PlanBlockForm } from "./forms";
import { DOW, PLATFORM_COLOR, PLATFORM_NAME, dowOf, md, money, money0 } from "./lib/format";
import { appUrl, useGig } from "./lib/gig";
import { away, summarize } from "./lib/summary";

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function Command() {
  const { store, loading, error, refresh, mutate } = useGig();

  const common = (
    <>
      <Action.Push title="Log Income or Shift" icon={Icon.Plus} target={<LogShiftForm />} shortcut={{ modifiers: ["cmd"], key: "n" }} />
      <Action.Push title="Plan Block" icon={Icon.Calendar} target={<PlanBlockForm />} shortcut={{ modifiers: ["cmd"], key: "p" }} />
      <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={refresh} shortcut={{ modifiers: ["cmd"], key: "r" }} />
      <Action.OpenInBrowser title="Open Summit" url={appUrl()} shortcut={{ modifiers: ["cmd"], key: "o" }} />
    </>
  );

  if (error || !store) {
    return (
      <List isLoading={loading}>
        <List.EmptyView icon={Icon.Warning} title="Can’t reach your Summit data" description={error || "Add your connection key in the extension preferences."} />
      </List>
    );
  }

  const s = summarize(store);
  const row = (title: string, value: string, icon: any, color?: Color) => (
    <List.Item key={title} title={title} icon={{ source: icon, tintColor: color }} accessories={[{ text: value }]} actions={<ActionPanel>{common}</ActionPanel>} />
  );

  const period = (title: string, g: any, line: string) => (
    <List.Section title={title} subtitle={line}>
      {row(`${title}: earned`, `${money0(g.earned)} of ${money0(g.goal)}`, Icon.Coins, g.met ? Color.Green : undefined)}
      {row(`${title}: still planned`, money0(g.planned), Icon.Calendar, Color.Blue)}
      {g.met ? row(`${title}: days off left`, String(g.daysOff), Icon.CheckCircle, Color.Green) : row(`${title}: still to plan`, money0(g.shortfall), Icon.ExclamationMark, g.shortfall ? Color.Orange : Color.Green)}
    </List.Section>
  );

  return (
    <List isLoading={loading} navigationTitle="Where I Stand">
      <List.Section title="Today">
        {row("Earned", money(s.earned), Icon.Coins)}
        {s.plannedToday > 0 ? row("Still planned today", `${money0(s.plannedToday)} (makes ${money0(s.earned + s.plannedToday)})`, Icon.Calendar, Color.Blue) : null}
        {s.todaysPlans.map((p: any) => {
          const logged = store.planLogged(p);
          return (
            <List.Item
              key={p.id}
              icon={{ source: logged ? Icon.CheckCircle : Icon.Circle, tintColor: PLATFORM_COLOR[p.platform] }}
              title={p.startTime ? `${p.startTime}–${p.endTime}` : "Anytime"}
              subtitle={`${p.platform === "income" ? p.source || "Income" : PLATFORM_NAME[p.platform]}${p.tag ? `, ${p.tag}` : ""}`}
              accessories={[{ tag: logged ? { value: "Logged", color: Color.Green } : { value: "Planned", color: Color.Blue } }, { text: `${money0(p.estimate)} est` }]}
              actions={
                <ActionPanel>
                  {!logged ? <Action.Push title="Log It" icon={Icon.Check} target={<LogShiftForm planId={p.id} />} /> : null}
                  <Action
                    title="Delete Plan"
                    icon={Icon.Trash}
                    style={Action.Style.Destructive}
                    onAction={async () => {
                      await mutate((st: any) => st.deletePlan(p.id));
                      await showToast({ style: Toast.Style.Success, title: "Plan deleted" });
                    }}
                  />
                  {common}
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
      {period("This week", s.wk, s.weekLine)}
      {period("This month", s.mo, s.monthLine)}
      {s.savings.length ? (
        <List.Section title="Savings">
          {s.savings.map((g: any) => row(g.name, `${money0(g.saved)} of ${money0(g.target)}${g.perMonth ? `, ${money0(g.perMonth)} a month to make ${md(g.by)}` : ""}`, Icon.Flag, g.left ? undefined : Color.Green))}
        </List.Section>
      ) : null}
      {s.milestones.length ? (
        <List.Section title="Milestones">
          {s.milestones.slice(0, 6).map((m: any) => (
            <List.Item
              key={m.id}
              icon={Icon.Circle}
              title={m.title}
              subtitle={m.group}
              accessories={[{ text: away(m.date, s.today) }, { tag: md(m.date) }]}
              actions={
                <ActionPanel>
                  <Action
                    title="Mark Done"
                    icon={Icon.Check}
                    onAction={async () => {
                      await mutate((st: any) => st.setMilestoneDone(m.id, true));
                      await showToast({ style: Toast.Style.Success, title: `Done: ${m.title}` });
                    }}
                  />
                  {common}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}
      <List.Section title="Coming up">
        {s.upcoming
          .filter((p: any) => p.date !== s.today)
          .map((p: any) => (
            <List.Item
              key={p.id}
              icon={{ source: Icon.Clock, tintColor: PLATFORM_COLOR[p.platform] }}
              title={`${DOW[dowOf(p.date)]} ${p.startTime ? `${p.startTime}–${p.endTime}` : "anytime"}`}
              subtitle={p.platform === "income" ? p.source || "Income" : PLATFORM_NAME[p.platform]}
              accessories={[{ text: `${money0(p.estimate)} est` }]}
              actions={<ActionPanel>{common}</ActionPanel>}
            />
          ))}
      </List.Section>
    </List>
  );
}
