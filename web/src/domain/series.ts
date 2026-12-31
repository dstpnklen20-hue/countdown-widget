import { DateTime } from "luxon";
import { type DayOfWeek, type LocalDate, dayOfWeek, daysBetween, lengthOfMonth, parts, plusDays } from "../core/date";
import { advanced, nextAfter, parseRule, toRRule } from "../core/repeatRule";
import { type Task, newId } from "../data/model";
import { dueDay, localDateOf, seriesOffset, zone } from "./dates";
import { nextOccurrence, skippedDays, toExDates } from "./tasks";
import { DEFAULT_BLOCK_MINUTES, MIN_BLOCK_MINUTES } from "./calendar";

/** Port of domain/Series.kt: which occurrences of a repeating event or task a change applies to, as Google Calendar asks. */
export type SeriesScope = "ONE" | "FOLLOWING" | "ALL";

export const SCOPES: { key: SeriesScope; label: string }[] = [
  { key: "ONE", label: "Только это событие" },
  { key: "FOLLOWING", label: "Это и последующие" },
  { key: "ALL", label: "Все события" },
];

/** The same for a task. */
export const TASK_SCOPES: { key: SeriesScope; label: string }[] = [
  { key: "ONE", label: "Только эту задачу" },
  { key: "FOLLOWING", label: "Эту и последующие" },
  { key: "ALL", label: "Все задачи" },
];

/** Whether a move has to ask which repeats it is for: a finished task has none left. */
export const hasRepeats = (t: Task): boolean => t.repeatRule != null && t.dueAt != null && (!!t.isEvent || t.status === "OPEN");

/** [day] is a day here; the series keeps the days it skips in its own zone. */
export const withSkipped = (t: Task, day: LocalDate): Task => ({ ...t, exDates: toExDates([...skippedDays(t), plusDays(day, seriesOffset(t))]) });

/**
 * Due days of a repeating entry from its first one up to [until], skipped ones included (they
 * still count for COUNT, as in RFC 5545). A single day for an entry that does not repeat.
 */
export function occurrenceDays(t: Task, until: LocalDate, max = 5_000): LocalDate[] {
  const first = dueDay(t);
  if (!first) return [];
  const out = [first];
  let r = parseRule(t.repeatRule);
  if (!r) return out;
  const offset = seriesOffset(t);
  let day = plusDays(first, offset);
  while (out.length < max) {
    const next = nextAfter(r, day);
    if (!next || plusDays(next, -offset) > until) break;
    r = advanced(r);
    day = next;
    out.push(plusDays(day, -offset));
  }
  return out;
}

const plusDaysAt = (at: number, days: number) => DateTime.fromMillis(at, { zone: zone() }).plus({ days }).toMillis();
const plusMinutesAt = (at: number, minutes: number) => DateTime.fromMillis(at, { zone: zone() }).plus({ minutes }).toMillis();

/** The entry as it is on the occurrence due on [day]: the same length, moved to that day. */
export function atOccurrence(t: Task, day: LocalDate): Task {
  const first = dueDay(t);
  if (!first) return t;
  const days = daysBetween(first, day);
  if (days === 0) return t;
  return { ...t, startAt: t.startAt != null ? plusDaysAt(t.startAt, days) : null, dueAt: t.dueAt != null ? plusDaysAt(t.dueAt, days) : null };
}

/**
 * The occurrence due on [occurrence] with its start moved by [startMinutes] and its end by
 * [endMinutes] (a block dragged or stretched on the time grid). A task with only a due time is a
 * block of DEFAULT_BLOCK_MINUTES from it: stretching it gives it a start.
 */
export function shifted(t: Task, occurrence: LocalDate, startMinutes: number, endMinutes: number): Task {
  const occ = atOccurrence(t, occurrence);
  const due = occ.dueAt;
  if (due == null) return occ;
  const start = occ.startAt != null && occ.startAt < due ? occ.startAt : null;
  if (start != null) {
    const s = plusMinutesAt(start, startMinutes);
    return { ...occ, startAt: s, dueAt: Math.max(plusMinutesAt(due, endMinutes), s + MIN_BLOCK_MINUTES * 60_000) };
  }
  if (startMinutes === endMinutes) return { ...occ, dueAt: plusMinutesAt(due, startMinutes) };
  const end = Math.max(plusMinutesAt(due, DEFAULT_BLOCK_MINUTES + endMinutes), due + MIN_BLOCK_MINUTES * 60_000);
  return { ...occ, startAt: due, dueAt: end };
}

/**
 * The same rule for a series moved by [days], the occurrence now on [movedTo]: its weekdays, day of the
 * month and last day move along. "The last Thursday" moved to a Friday becomes the last Friday when
 * that Friday is the month's last, else the first (second...) one.
 */
export function movedRule(rrule: string | null, days: number, movedTo: LocalDate): string | null {
  const r = parseRule(rrule);
  if (!r || days === 0) return rrule;
  const turn = (d: DayOfWeek) => ((((d - 1 + days) % 7) + 7) % 7) + 1 as DayOfWeek;
  const dayOfMonth = parts(movedTo)[2];
  const last = dayOfMonth + 7 > lengthOfMonth(movedTo);
  const ordinal = (was: number) => (last && (was < 0 || dayOfMonth > 28) ? -1 : Math.ceil(dayOfMonth / 7));
  return toRRule({
    ...r,
    byDay: r.freq === "WEEKLY" ? r.byDay.map((w) => ({ ...w, day: turn(w.day) })).sort((a, b) => a.day - b.day)
      : r.byDay.length === 1 && r.byDay[0].ordinal ? [{ day: dayOfWeek(movedTo), ordinal: ordinal(r.byDay[0].ordinal) }]
        : r.byDay,
    byMonthDay: r.byMonthDay != null && r.byMonthDay > 0 ? parts(movedTo)[2] : r.byMonthDay,
    until: r.until != null ? plusDays(r.until, days) : null,
  });
}

/**
 * A rule read from a text names the days a thing starts on ("каждый понедельник с 23 до 1"), and the
 * series is counted by the days it ends on: past midnight the rule moves along.
 */
export function ruleFromStart<T extends Partial<Task>>(t: T): T {
  if (!t.repeatRule || t.startAt == null || t.dueAt == null || t.isAllDay) return t;
  const from = localDateOf(t.startAt), to = localDateOf(t.dueAt);
  return from === to ? t : { ...t, repeatRule: movedRule(t.repeatRule, daysBetween(from, to), to) };
}

/** What one change of a series does: rows to store as they are now, and ids that go to the trash. */
export interface SeriesChange { save: Task[]; delete: string[] }

/**
 * Saves [edited], the occurrence of [master] due on [occurrence] as the user changed it.
 * ONE takes it out of the series as an entry of its own; FOLLOWING ends the series the day before
 * and starts a new one from it; ALL changes the series, moving it by as many days as this
 * occurrence moved and giving it the new times.
 *
 * A task is ticked off and moves on, so its row is always the nearest occurrence: when ONE takes
 * that one out, the series goes on to the next (and is over if there is none).
 */
export function editSeries(master: Task, occurrence: LocalDate, edited: Task, scope: SeriesScope, now: number): SeriesChange {
  const first = dueDay(master);
  const repeats = master.repeatRule != null && first != null;
  let effective = scope;
  if (!repeats) effective = "ALL";
  else if (scope === "FOLLOWING" && occurrence <= first!) effective = "ALL";
  switch (effective) {
    case "ONE": {
      const rest = master.isEvent || occurrence > first! ? withSkipped(master, occurrence) : nextOccurrence(master, master.dueAt!, false);
      if (!rest) return { save: [{ ...edited, id: master.id, repeatRule: null, exDates: null }], delete: [] };
      return {
        save: [rest, { ...edited, id: newId(), repeatRule: null, exDates: null, seriesId: master.id, createdAt: now, updatedAt: now }],
        delete: [],
      };
    }
    case "ALL": {
      if (!repeats) return { save: [{ ...edited, id: master.id }], delete: [] };
      const editedDay = dueDay(edited);
      if (!editedDay) return { save: [{ ...edited, id: master.id }], delete: [] };
      // The series keeps its first day, moved by as many days as this occurrence moved.
      const moved = atOccurrence(edited, plusDays(editedDay, -daysBetween(first!, occurrence)));
      const days = daysBetween(occurrence, editedDay);
      return {
        save: [{
          ...moved, id: master.id, seriesId: master.seriesId, createdAt: master.createdAt, updatedAt: master.updatedAt,
          repeatRule: edited.repeatRule === master.repeatRule ? movedRule(master.repeatRule, days, editedDay) : edited.repeatRule,
          exDates: toExDates([...skippedDays(master)].map((d) => plusDays(d, days))),
        }],
        delete: [],
      };
    }
    case "FOLLOWING": {
      const [ended, rest] = splitSeries(master, occurrence);
      const sameRule = edited.repeatRule === master.repeatRule;
      const editedDay = dueDay(edited) ?? occurrence;
      const days = daysBetween(occurrence, editedDay);
      const from = plusDays(occurrence, seriesOffset(master));
      const skipped = [...skippedDays(master)].filter((d) => d >= from).map((d) => plusDays(d, days));
      return {
        save: [
          ended,
          {
            ...edited, id: newId(), repeatRule: sameRule ? movedRule(rest, days, editedDay) : edited.repeatRule, exDates: toExDates(skipped), seriesId: null,
            createdAt: now, updatedAt: now,
          },
        ],
        delete: [],
      };
    }
  }
}

/** Deletes the occurrence of [master] due on [occurrence], the ones after it too, or the whole series. */
export function deleteFromSeries(master: Task, occurrence: LocalDate, scope: SeriesScope): SeriesChange {
  const first = dueDay(master);
  const repeats = master.repeatRule != null && first != null;
  if (!repeats || scope === "ALL") return { save: [], delete: [master.id] };
  if (scope === "ONE") {
    // An open task always stands on its own day, so it goes on to the next one instead (as in editSeries).
    if (master.isEvent || occurrence > first!) return { save: [withSkipped(master, occurrence)], delete: [] };
    const rest = nextOccurrence(master, master.dueAt!, false);
    return rest ? { save: [rest], delete: [] } : { save: [], delete: [master.id] };
  }
  if (occurrence <= first!) return { save: [], delete: [master.id] };
  return { save: [splitSeries(master, occurrence)[0]], delete: [] };
}

/**
 * Ends [master] before [occurrence]: with UNTIL the day before, or for a rule counted with COUNT,
 * with as many occurrences as there were before. Returns the ended series and the rule (RRULE
 * text) for the rest of it: the same rule with the remaining COUNT.
 */
function splitSeries(master: Task, occurrence: LocalDate): [Task, string | null] {
  const r = parseRule(master.repeatRule);
  if (!r) return [master, null];
  const before = occurrenceDays(master, plusDays(occurrence, -1)).length;
  const from = plusDays(occurrence, seriesOffset(master));
  const ended = r.count != null ? { ...r, count: before } : { ...r, until: plusDays(from, -1) };
  const rest = r.count != null ? { ...r, count: Math.max(r.count - before, 1) } : r;
  return [
    { ...master, repeatRule: toRRule(ended), exDates: toExDates([...skippedDays(master)].filter((d) => d < from)) },
    toRRule(rest),
  ];
}
