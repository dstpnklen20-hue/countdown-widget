import { useEffect, useRef, useState } from "react";
import { type LocalDate, daysBetween, plusDays } from "../core/date";
import { parseRule } from "../core/repeatRule";
import type { ReminderSpec } from "../data/actions";
import { INBOX_ID, PERSONAL_CALENDAR_ID, type Task, blank, cssColor } from "../data/model";
import { allDayDue, dayOf, dueDay, localTimeOf, timedDue, todayDate } from "../domain/dates";
import { type SeriesScope, SCOPES, atOccurrence, movedRule } from "../domain/series";
import { repeatDescription } from "../domain/tasks";
import { DateField, MenuButton, ScopeAsk, Swatches, TimeField, TitleField } from "./common";
import { useData, useToday } from "./context";
import { CALENDAR_COLORS, REMINDER_PRESETS, formatEventSpan, reminderLabel } from "./format";
import { EntryCard } from "./EntryCard";
import { Icon } from "./icons";
import { RepeatPicker } from "./RepeatPicker";
import { copyTaskLink } from "./TaskDetail";
import { PREVIEW_ID } from "./TimeGrid";

/** An event to edit ([task]) or to create (from [init]); [occurrence] is the day of a repeat that was clicked. */
export interface EventDraft {
  task: Task | null;
  init?: Partial<Task>;
  occurrence?: LocalDate;
  /** What was clicked: the card opens beside it. A new event opens beside its own block. */
  anchor?: DOMRect;
}

interface Span { startDate: LocalDate; start: number; endDate: LocalDate; end: number; allDay: boolean }

function spanOf(t: Task): Span {
  const due = t.dueAt ?? timedDue(todayDate(), 10 * 60).at;
  const start = t.startAt != null && t.startAt <= due ? t.startAt : due;
  const allDay = !!t.isAllDay;
  return {
    startDate: dayOf(t, start), start: allDay ? 9 * 60 : localTimeOf(start),
    endDate: dayOf(t, due), end: allDay ? 10 * 60 : localTimeOf(due), allDay,
  };
}

/** Like EventTime in the app: moving the start keeps the length; an end before the start is the next morning. */
function withStart(s: Span, date: LocalDate, time: number): Span {
  const length = daysBetween(s.startDate, s.endDate) * 1440 + (s.end - s.start);
  const total = time + Math.max(length, 0);
  return { ...s, startDate: date, start: time, endDate: plusDays(date, Math.floor(total / 1440)), end: total % 1440 };
}

function withEnd(s: Span, date: LocalDate, time: number): Span {
  let endDate = date;
  // It ran past midnight only because of its times: a later time brings it back to its day.
  if (!s.allDay && date === s.endDate && date === plusDays(s.startDate, 1) && s.end <= s.start && time > s.start) endDate = s.startDate;
  if (!s.allDay && date === s.startDate && time <= s.start) endDate = plusDays(date, 1);
  if (endDate < s.startDate) endDate = s.startDate;
  return { ...s, endDate, end: time };
}

function apply(s: Span, t: Task): Task {
  if (s.allDay) {
    const last = s.endDate < s.startDate ? s.startDate : s.endDate;
    const a = allDayDue(s.startDate), b = allDayDue(last);
    return { ...t, startAt: a.at, dueAt: b.at, isAllDay: 1, timeZone: a.timeZone, startZone: null, endZone: null };
  }
  const a = timedDue(s.startDate, s.start), b = timedDue(s.endDate, s.end);
  return { ...t, startAt: a.at, dueAt: Math.max(b.at, a.at), isAllDay: 0, timeZone: a.timeZone };
}

/** Calendars switched off in this browser (useCalendarSettings). */
function hiddenCalendars(): string[] {
  try { return JSON.parse(localStorage.getItem("tiktak.cal.hidden") ?? "[]"); } catch { return []; }
}

const EVENT_TYPES: { key: string | null; label: string }[] = [
  { key: null, label: "Обычное событие" }, { key: "FOCUS", label: "◎ Время для работы" }, { key: "AWAY", label: "Нет на месте" },
];

const ALL_DAY_PRESETS = [
  { label: "В день события (9:00)", minutes: 0 }, { label: "За день (9:00)", minutes: 1440 }, { label: "За 2 дня (9:00)", minutes: 2880 }, { label: "За неделю (9:00)", minutes: 7 * 1440 },
];

export function EventEditor({ draft, onClose, onTask, onPreview }: {
  draft: EventDraft; onClose: () => void; onTask: (id: string, at?: DOMRect) => void;
  /** A new event as it is now, to show in the calendar under the window; null when it closes. */
  onPreview: (t: Task | null) => void;
}) {
  const { store, actions, toast } = useData();
  const master = draft.task;
  const isNew = master == null;
  const repeating = !!master?.repeatRule;
  const occurrence = master ? draft.occurrence ?? dueDay(master) ?? todayDate() : undefined;
  // A repeat opens as it is on its own day.
  const base: Task = master ? atOccurrence(master, occurrence!) : blank.task({ isEvent: 1, ...draft.init });
  const [title, setTitle] = useState(base.title);
  const [span, setSpan] = useState<Span>(spanOf(base));
  const [repeat, setRepeat] = useState<string | null>(base.repeatRule);
  const [calendarId, setCalendarId] = useState<string>(base.calendarId ?? PERSONAL_CALENDAR_ID);
  const [location, setLocation] = useState(base.location ?? "");
  const [content, setContent] = useState(base.content);
  const [color, setColor] = useState<number | null>(base.color);
  const [type, setType] = useState<string | null>(base.eventType);
  const [countdown, setCountdown] = useState(base.displayMode === "COUNTDOWN");
  const [reminders, setReminders] = useState<ReminderSpec[]>(() =>
    master ? actions.reminders(master.id).filter((r) => r.absoluteAt == null).map((r) => ({ offsetMinutes: r.offsetMinutes ?? 0, kind: r.kind }))
      : actions.defaultReminders(base.calendarId, !!base.isAllDay));
  const [ask, setAsk] = useState<null | "save" | "delete" | "task" | "leave">(null);
  const [dateOpen, setDateOpen] = useState(isNew);
  const [moreOpen, setMoreOpen] = useState(false);
  /** A new entry can be a task instead: same title and time, a checkbox instead of a calendar. */
  const [asTask, setAsTask] = useState(false);
  const [listId, setListId] = useState(INBOX_ID);
  const today = useToday();
  const calendars = store.live("calendars").sort((a, b) => a.sortOrder - b.sortOrder);
  const calendarColor = cssColor(calendars.find((c) => c.id === calendarId)?.color);

  const edited = (): Task => apply(span, {
    ...base, title: title.trim() || "(Без названия)", repeatRule: repeat, location: location.trim() || null,
    content, color, calendarId: calendarId === PERSONAL_CALENDAR_ID ? null : calendarId, eventType: type,
    displayMode: countdown ? "COUNTDOWN" : "NORMAL", isEvent: 1,
  });

  // The picked time stays marked in the calendar while the event is being filled in, and follows the fields.
  useEffect(() => {
    if (isNew) onPreview({ ...(asTask ? taskOf(edited()) : edited()), id: PREVIEW_ID, title: title.trim() || (asTask ? "Новая задача" : "Новое событие") });
  }, [isNew, asTask, listId, title, span, calendarId, color, type, repeat]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPreview(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** The entry as a task of [listId]: what only events have is left out. */
  const taskOf = (t: Task): Task => ({ ...t, isEvent: 0, listId, calendarId: null, eventType: null, location: null });

  const save = (scope: SeriesScope = "ALL") => {
    if (isNew && asTask) {
      const id = actions.saveEvent(taskOf(edited()), reminders);
      toast({ text: `Задача «${title.trim() || "(Без названия)"}» создана` });
      return onTask(id, draft.anchor);
    }
    let undo: (() => void) | undefined;
    if (isNew) actions.saveEvent(edited(), reminders, undefined, undefined, "ALL", (u) => { undo = u; });
    else if (canClose) return onClose();
    else actions.saveEvent(edited(), reminders, store.get("tasks", master.id) ?? master, occurrence, scope, (u) => { undo = u; });
    onClose();
    // An event of a calendar that is switched off would seem to vanish: say where it went.
    if (hiddenCalendars().includes(calendarId)) {
      toast({ text: `Сохранено в календаре «${calendars.find((c) => c.id === calendarId)?.name ?? ""}», он сейчас скрыт («Календари и вид»)`, undo });
    } else toast({ text: isNew ? "Событие создано" : "Событие изменено", undo });
  };

  const remove = (scope: SeriesScope) => {
    if (!master) return;
    const undo = actions.deleteEvent(store.get("tasks", master.id) ?? master, occurrence!, scope);
    onClose();
    toast({ text: scope === "ONE" && repeating ? "Повтор удалён" : "Событие удалено", undo });
  };

  const copy = () => {
    if (!master) return;
    const c = actions.duplicate(store.get("tasks", master.id) ?? master, occurrence);
    onClose();
    toast({ text: `Копия: «${c.title}»${repeating ? ", без повтора" : ""}`, undo: () => actions.uncreate(c.id) });
  };

  const makeTask = (scope: SeriesScope = "ALL") => {
    if (!master) return;
    const now = store.get("tasks", master.id) ?? master;
    if (scope === "ONE") {
      let undo: (() => void) | undefined;
      const id = actions.saveEvent({ ...atOccurrence(now, occurrence!), isEvent: 0 }, reminders, now, occurrence, "ONE", (u) => { undo = u; });
      toast({ text: "Это событие теперь задача, остальные на месте", undo });
      return onTask(id, draft.anchor);
    }
    const undo = actions.update({ ...now, isEvent: 0 });
    toast({ text: repeating ? "Все события серии теперь задача" : "Теперь это задача", undo });
    onTask(master.id, draft.anchor);
  };

  /** A new day for the start: the weekday of a weekly repeat chosen before goes with it. */
  const setStart = (date: LocalDate, time: number) => {
    const days = daysBetween(span.startDate, date);
    // An unchanged rule of a series is moved when it is saved (editSeries).
    if (days && repeat && (isNew || repeat !== master?.repeatRule) && (parseRule(repeat)?.byDay.length ?? 0) <= 1) setRepeat(movedRule(repeat, days, date));
    setSpan(withStart(span, date, time));
  };

  const setAllDay = (allDay: boolean) => {
    setSpan({ ...span, allDay });
    // Reminders of an all-day event count from 9:00 of its day, so the defaults differ.
    if (isNew) setReminders(actions.defaultReminders(calendarId === PERSONAL_CALENDAR_ID ? null : calendarId, allDay));
  };

  // A click elsewhere closes the card, unless that would lose what was typed.
  const state = JSON.stringify([title, span, repeat, calendarId, location, content, color, type, countdown, reminders, asTask, listId]);
  const started = useRef(state);
  const canClose = isNew ? !title.trim() : state === started.current;

  /** Closing by the cross, Esc or a click elsewhere asks first when something was typed. */
  const leave = () => (canClose ? onClose() : setAsk("leave"));
  const trySave = () => (repeating && !canClose ? setAsk("save") : save());

  const presets = span.allDay ? ALL_DAY_PRESETS : REMINDER_PRESETS;
  return (
    <EntryCard anchor={draft.anchor} label={isNew ? (asTask ? "Новая задача" : "Новое событие") : "Событие"} canClose={canClose} onClose={onClose} onAsk={() => setAsk("leave")}>
      {isNew && (
        <div className="card-head">
          <div className="seg" role="group" aria-label="Что создать">
            <button className={asTask ? "" : "on"} aria-pressed={!asTask} onClick={() => setAsTask(false)}>Событие</button>
            <button className={asTask ? "on" : ""} aria-pressed={asTask} onClick={() => setAsTask(true)}>Задача</button>
          </div>
        </div>
      )}
      <div className="card-head">
        <button className="date-btn" aria-expanded={dateOpen} onClick={() => setDateOpen(!dateOpen)}>
          <Icon name="calendar" size={16} /><span>{formatEventSpan(edited(), today)}</span>
        </button>
        {repeat && <Icon name="repeat" size={14} color="var(--muted)" />}
        <div className="spacer" />
        <button className="icon-btn" aria-label="Закрыть" onClick={leave}><Icon name="close" size={18} /></button>
      </div>
      <div className="card-body">
        {dateOpen && (
          <div className="card-section">
            <label className="row"><input type="checkbox" checked={span.allDay} onChange={(e) => setAllDay(e.target.checked)} />Весь день</label>
            <div className="two">
              <DateField value={span.startDate} label="Начало, дата" onChange={(d) => setStart(d, span.start)} />
              {!span.allDay && <TimeField value={span.start} label="Начало, время" onChange={(t) => setStart(span.startDate, t)} />}
            </div>
            <div className="two">
              <DateField value={span.endDate} label="Конец, дата" onChange={(d) => setSpan(withEnd(span, d, span.end))} />
              {!span.allDay && <TimeField value={span.end} label="Конец, время" onChange={(t) => setSpan(withEnd(span, span.endDate, t))} />}
            </div>
            <RepeatPicker day={span.startDate} rule={repeat} onChange={setRepeat} />
            <div className="prop">
              {reminders.map((r) => (
                <button key={`${r.offsetMinutes}:${r.kind}`} className="chip" title="Убрать" onClick={() => setReminders(reminders.filter((x) => x !== r))}>
                  {r.kind === "ALARM" ? "⏰" : "🔔"} {reminderLabel(r.offsetMinutes, span.allDay)} ✕
                </button>
              ))}
              <select className="field" style={{ width: "auto" }} value="" aria-label="Добавить напоминание"
                onChange={(e) => {
                  const m = Number(e.target.value);
                  if (e.target.value !== "" && !reminders.some((r) => r.offsetMinutes === m)) setReminders([...reminders, { offsetMinutes: m, kind: "NOTIFY" }]);
                }}>
                <option value="">+ Напоминание</option>
                {presets.map((p) => <option key={p.minutes} value={p.minutes}>{p.label}</option>)}
              </select>
            </div>
          </div>
        )}
        <TitleField autoFocus={isNew} value={title} onChange={setTitle} onEnter={trySave} />
        <textarea className="plain" rows={Math.max(2, Math.min(content.split("\n").length, 14))} value={content} placeholder="Описание" aria-label="Описание" onChange={(e) => setContent(e.target.value)} />
        {!asTask && <div className="prop card-place">
          <span className="icon"><Icon name="place" size={16} /></span>
          <input className="plain" value={location} placeholder="Место" aria-label="Место" onChange={(e) => setLocation(e.target.value)} />
        </div>}
        {moreOpen && !asTask && (
          <div className="card-section">
            <select className="field" value={type ?? ""} aria-label="Тип события" onChange={(e) => setType(e.target.value || null)}>
              {EVENT_TYPES.map((t) => <option key={t.label} value={t.key ?? ""}>{t.label}</option>)}
            </select>
            <label className="row"><input type="checkbox" checked={countdown} onChange={(e) => setCountdown(e.target.checked)} />Отсчёт дней до события</label>
            <div className="muted small">Цвет {color == null && calendarColor ? "(сейчас — цвет календаря)" : ""}</div>
            <Swatches value={color} onChange={setColor} palette={CALENDAR_COLORS} />
          </div>
        )}
        {!asTask && <div className="prop card-adds">
          <button className={`chip ${moreOpen ? "on" : ""}`} onClick={() => setMoreOpen(!moreOpen)}>+ Тип, цвет, отсчёт</button>
        </div>}
        {repeating && repeat !== master?.repeatRule && <div className="muted small">Новый повтор: {repeatDescription({ ...base, repeatRule: repeat })}</div>}
        {(ask === "save" || ask === "delete") && (
          <ScopeAsk key={ask} title={ask === "save" ? "Изменить повторяющееся событие:" : "Удалить повторяющееся событие:"} options={SCOPES}
            danger={ask === "delete" ? "ALL" : undefined} onPick={(k) => (ask === "save" ? save(k) : remove(k))} onCancel={() => setAsk(null)} />
        )}
        {ask === "task" && (
          <ScopeAsk title="Сделать задачей:" options={SCOPES.filter((sc) => sc.key !== "FOLLOWING")} onPick={makeTask} onCancel={() => setAsk(null)} />
        )}
        {ask === "leave" && (
          <ScopeAsk title={isNew ? "Сохранить введённое?" : "Сохранить изменения?"} options={[{ key: "SAVE", label: "Сохранить" }, { key: "DROP", label: "Не сохранять" }]} danger="DROP"
            onPick={(k) => (k === "DROP" ? onClose() : trySave())} onCancel={() => setAsk(null)} />
        )}
      </div>
      <div className="card-foot">
        {asTask && (
          <select className="plain-select" value={listId} aria-label="Список" onChange={(e) => setListId(e.target.value)}>
            {store.live("task_lists").sort((a, b) => Number(b.isInbox) - Number(a.isInbox) || a.sortOrder - b.sortOrder)
              .map((l) => <option key={l.id} value={l.id}>{l.isInbox || l.id === INBOX_ID ? "Входящие" : l.name}</option>)}
          </select>
        )}
        {!asTask && calendars.length > 0 && (
          <select className="plain-select" value={calendarId} aria-label="Календарь" onChange={(e) => setCalendarId(e.target.value)}>
            {calendars.map((c) => <option key={c.id} value={c.id}>● {c.name}</option>)}
          </select>
        )}
        <div className="spacer" />
        {!isNew && (
          <MenuButton label="Ещё" up items={[
            { label: "Копия", icon: "copy", onClick: copy },
            {
              label: "Копировать ссылку", icon: "link", onClick: () => {
                void copyTaskLink(master.id).then((ok) => toast({ text: ok ? "Ссылка на событие скопирована" : "Браузер не дал скопировать ссылку" }));
              },
            },
            { label: "Сделать задачей", icon: "done", onClick: () => (repeating ? setAsk("task") : makeTask()) },
            { label: "Удалить", icon: "trash", danger: true, onClick: () => (repeating ? setAsk("delete") : remove("ALL")) },
          ]} />
        )}
        {(isNew || !canClose) && <button className="btn" onClick={onClose}>Отмена</button>}
        <button className="btn primary" onClick={trySave}>Сохранить</button>
      </div>
    </EntryCard>
  );
}
