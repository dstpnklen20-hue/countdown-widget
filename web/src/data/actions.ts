import { splitListName } from "../domain/listIcon";
import type { LocalDate } from "../core/date";
import { daysBetween, plusDays, toEpochDay } from "../core/date";
import { QuickAddParser } from "../core/quickAdd";
import { parseRule, toRRule } from "../core/repeatRule";
import { type Due, allDayDue, dueDay, localDateOf, nowMinute, timedDue, todayDate } from "../domain/dates";
import { type SeriesScope, atOccurrence, deleteFromSeries, editSeries, movedRule, ruleFromStart } from "../domain/series";
import { type FilterKey, daysLater, durationMinutes, nextOccurrence, skippedDays, toExDates } from "../domain/tasks";
import {
  type Tag,
  type CalendarLayer, type ChecklistItem, type Kind, type Tables, type Folder, type Section, type Habit, INBOX_ID, PERSONAL_CALENDAR_ID, type Reminder, type Task, type TaskList,
  blank, newId, now,
} from "./model";

/** What a reminder is, without its identity: two equal ones are the same reminder. */
export interface ReminderSpec { offsetMinutes: number; kind: Reminder["kind"] }

/** Colour of the "Личное" calendar the app seeds (DatabaseSeeder.PERSONAL_CALENDAR_COLOR). */
const PERSONAL_CALENDAR_COLOR = 0xff039be5 | 0;
import { type IcsItem, importedOver, nameUuid } from "./ics";
import type { Rows } from "./store";

/**
 * Everything the page changes, written the way the app's repositories write it
 * (data/TaskRepository.kt, HabitRepository.kt), so phones see the same rows they would make.
 */
export class Actions {
  constructor(private store: Rows) {}

  /** How long tasks lasted before they lost their time (unplanned, or put into the all-day row), to give it back. */
  private lengths = new Map<string, number>();

  /**
   * How to undo the change of the row [before] made just now: only the columns it changed go back,
   * so what was edited since (here or on the phone) stays.
   */
  private undoOf<K extends Kind>(kind: K, before: Tables[K]): () => void {
    const id = kind === "task_tags" ? "" : (before as { id: string }).id;
    const after = this.store.get(kind, id) as Record<string, unknown> | undefined;
    const was = before as unknown as Record<string, unknown>;
    const changed = after ? Object.keys(was).filter((n) => n !== "updatedAt" && was[n] !== after[n]) : [];
    return () => {
      const row = this.store.get(kind, id) as Record<string, unknown> | undefined;
      if (!row || !changed.length) return;
      this.store.put(kind, { ...row, ...Object.fromEntries(changed.map((n) => [n, was[n]])) } as unknown as Tables[K]);
    };
  }

  /**
   * Takes back rows an undone action had created. They are not wiped but left as deleted rows, so
   * other devices drop them too; created "at 0", they don't show in the trash (see inTrash).
   */
  private takeBack(ids: string[]): void {
    const rows = this.store.all("tasks").filter((t) => ids.includes(t.id) || (t.parentId != null && ids.includes(t.parentId)));
    if (rows.length) this.store.put("tasks", ...rows.map((t) => ({ ...t, deleted: 1 as const, createdAt: 0 })));
  }

  private maxSort(kind: "tasks" | "task_lists" | "habits" | "checklist_items", filter: (r: any) => boolean = () => true): number {
    let max = 0;
    for (const r of this.store.all(kind)) if (filter(r)) max = Math.max(max, (r as { sortOrder: number }).sortOrder);
    return max;
  }

  /**
   * The rows the app seeds on every device with the same ids (DatabaseSeeder.kt): an account used
   * on the web first gets them here.
   */
  ensureBasics(): void {
    this.store.seed("task_lists", blank.list({
      id: INBOX_ID, name: "Входящие", isInbox: 1, sortOrder: Number.MIN_SAFE_INTEGER, createdAt: 0, updatedAt: 0,
    }));
    this.store.seed("calendars", blank.calendar({
      id: PERSONAL_CALENDAR_ID, name: "Личное", color: PERSONAL_CALENDAR_COLOR, sortOrder: Number.MIN_SAFE_INTEGER, createdAt: 0, updatedAt: 0,
    }));
  }

  // --- Tasks ---

  createTask(init: Partial<Task>, tagNames: string[] = []): Task {
    const [task] = this.store.put("tasks", blank.task({ ...init, sortOrder: this.maxSort("tasks") + 1 }));
    if (tagNames.length) this.setTags(task.id, tagNames);
    return task;
  }

  /**
   * Quick add with natural-language parsing; tasks inherit list or date from the view they are
   * added in (TaskRepository.quickAdd).
   */
  quickAdd(text: string, filter: FilterKey, sectionId: string | null = null): Task | null {
    if (!text.trim()) return null;
    const parsed = new QuickAddParser(todayDate(), nowMinute()).parse(text, true);
    const lists = this.store.live("task_lists");
    const named = parsed.listName ? this.listNamed(parsed.listName) : undefined;
    const listId = named?.id
      ?? (filter.startsWith("list:") && lists.some((l) => l.id === filter.slice(5)) ? filter.slice(5) : INBOX_ID);
    let due: Due | null = parsed.date ? (parsed.time != null ? timedDue(parsed.date, parsed.time) : allDayDue(parsed.date)) : null;
    if (!due) {
      if (filter === "today" || filter === "week") due = allDayDue(todayDate());
      else if (filter === "tomorrow") due = allDayDue(plusDays(todayDate(), 1));
    }
    // "с 15 до 17" or "2 часа": the task lasts from its start to its end.
    const length = parsed.time == null ? null
      : parsed.endTime != null ? (parsed.endTime - parsed.time + 1440) % 1440 || null : parsed.durationMinutes;
    // A countdown runs to the start of what it counts to, once.
    const countdown = filter === "countdowns";
    const lasts = !countdown && due && !due.isAllDay && length != null && length < 1440 ? length : null;
    const lastDay = countdown ? null : parsed.endDate;
    const filterTag = filter.startsWith("tag:") ? this.store.get("tags", filter.slice(4))?.name : undefined;
    const task = this.createTask(
      ruleFromStart({
        // A list there is no such: its name stays in the title rather than vanish.
        title: [parsed.title, parsed.listName && !named ? `~${parsed.listName}` : ""].filter(Boolean).join(" ") || text.trim(),
        listId,
        sectionId: sectionId && this.store.get("sections", sectionId)?.listId === listId ? sectionId : null,
        priority: parsed.priority ?? 0,
        startAt: lasts != null || lastDay ? due!.at : null,
        dueAt: due ? (lastDay ? allDayDue(lastDay).at : due.at + (lasts ?? 0) * 60_000) : null,
        isAllDay: due?.isAllDay ? 1 : 0,
        timeZone: due?.timeZone ?? null,
        repeatRule: parsed.repeat && !(countdown && parsed.repeat.until) ? toRRule(parsed.repeat) : null,
        displayMode: countdown ? "COUNTDOWN" : "NORMAL",
      }),
      [...new Set([...parsed.tags, ...(filterTag ? [filterTag] : [])])],
    );
    if (due && !due.isAllDay) this.addReminder(task.id, 0);
    return task;
  }

  /** The live list called [name], with or without the emoji of its icon. */
  listNamed(name: string): TaskList | undefined {
    const n = name.toLowerCase();
    return this.store.live("task_lists").find((l) => splitListName(l.name).text.toLowerCase() === n || l.name.toLowerCase() === n);
  }

  /** Saves the edited task; returns how to undo exactly this edit. */
  update(task: Task): () => void {
    const before = this.store.get("tasks", task.id);
    this.store.put("tasks", task);
    return before ? this.undoOf("tasks", before) : () => {};
  }

  /** The length the task had before it lost its time in this tab, else null. */
  lastLength(taskId: string): number | null {
    return this.lengths.get(taskId) ?? null;
  }

  /**
   * A new date and time; a task that lasts a while starts then and keeps its length (TaskDetailViewModel.setDue).
   * Without a date there is nothing to repeat from: the repeat goes too. Returns how to undo it.
   */
  setDue(task: Task, due: Due | null, keepLength: number | null): () => void {
    let next: Task;
    const had = durationMinutes(task);
    if (had != null && (!due || due.isAllDay)) this.lengths.set(task.id, had);
    if (due && !due.isAllDay && keepLength != null) {
      next = { ...task, startAt: due.at, dueAt: due.at + keepLength * 60_000, isAllDay: 0, timeZone: due.timeZone };
    } else {
      next = { ...task, startAt: null, dueAt: due?.at ?? null, isAllDay: due?.isAllDay ? 1 : 0, timeZone: due?.timeZone ?? null };
      if (!due) next = { ...next, repeatRule: null, exDates: null };
    }
    // "Every Monday" put on a Wednesday goes on on Wednesdays; a rule with several weekdays stays as it is.
    const from = dueDay(task), to = dueDay(next);
    if (next.repeatRule && from && to) {
      // The rule counts the days a task ends on: a night shift moved to the daytime keeps its weekdays.
      const several = (parseRule(next.repeatRule)?.byDay.length ?? 0) > 1;
      const starts = daysBetween(localDateOf(task.startAt ?? task.dueAt!), localDateOf(next.startAt ?? next.dueAt!));
      const days = daysBetween(from, to) - (several ? starts : 0);
      if (days) next = { ...next, repeatRule: movedRule(next.repeatRule, days, to), exDates: toExDates([...skippedDays(task)].map((d) => plusDays(d, days))) };
    }
    const undos = [this.update(next)];
    if (due?.isAllDay && !task.isAllDay) undos.push(this.wholeDays(task.id));
    // Like TickTick: giving a task a time switches on an "at time" reminder by default.
    if (due && !due.isAllDay && !this.reminders(task.id).length) this.addReminder(task.id, 0);
    return () => undos.forEach((undo) => undo());
  }

  /** Reminders of a task that lost its time count in days: "15 minutes before" becomes "on the day". */
  private wholeDays(taskId: string): () => void {
    const undos: (() => void)[] = [];
    const seen = new Set<number>();
    for (const r of this.reminders(taskId)) {
      if (r.absoluteAt != null) continue;
      const offset = Math.floor(Math.max(r.offsetMinutes ?? 0, 0) / 1440) * 1440;
      if (offset !== r.offsetMinutes || seen.has(offset)) {
        this.store.put("reminders", { ...r, offsetMinutes: offset, deleted: seen.has(offset) ? 1 : 0 });
        undos.push(this.undoOf("reminders", r));
      }
      seen.add(offset);
    }
    return () => undos.forEach((undo) => undo());
  }

  /**
   * Completing a repeating task keeps it open and moves it to the next occurrence, its checklist and
   * subtasks open again; a completed copy (with the tags and the checklist as they were) is stored
   * for history (TaskRepository.setDone). Returns how to undo it.
   */
  setDone(task: Task, done: boolean, status: "DONE" | "WONT_DO" = "DONE"): () => void {
    const at = now();
    if (!done) return this.update({ ...task, status: "OPEN", completedAt: null });
    const next = nextOccurrence(task, at);
    if (!next) return this.update({ ...task, status, completedAt: at });
    // The copy's id says which occurrence it is, so one ticked off on two devices offline is one copy.
    const known = nameUuid(`done:${task.id}:${task.dueAt}`);
    const taken = this.store.get("tasks", known);
    const id = taken && !taken.deleted ? newId() : known;
    const before = this.store.get("tasks", task.id) ?? task;
    this.store.put("tasks",
      { ...task, id, status, completedAt: at, repeatRule: null, exDates: null, displayMode: "NORMAL", createdAt: at, updatedAt: at },
      next);
    const undos = [this.undoOf("tasks", before)];
    const tags = this.tagNames(task.id);
    if (tags.length) this.setTags(id, tags);
    const items = this.checklist(task.id);
    if (items.length) {
      this.store.put("checklist_items", ...items.map((c) =>
        blank.checklistItem({ id: nameUuid(`${id}:${c.id}`), taskId: id, title: c.title, sortOrder: c.sortOrder, checked: c.checked })));
    }
    const checked = items.filter((c) => c.checked);
    if (checked.length) {
      this.store.put("checklist_items", ...checked.map((c) => ({ ...c, checked: 0 as const })));
      undos.push(...checked.map((c) => this.undoOf("checklist_items", c)));
    }
    // Dated subtasks move with the series: "Окна" of this Saturday's cleaning are next Saturday's now.
    const days = daysBetween(dueDay(task)!, dueDay(next)!);
    const subtasks = this.store.live("tasks").filter((t) => t.parentId === task.id && !t.repeatRule && (t.status !== "OPEN" || t.dueAt != null));
    if (subtasks.length) {
      this.store.put("tasks", ...subtasks.map((t) => ({
        ...t, status: "OPEN" as const, completedAt: null, startAt: daysLater(t, t.startAt, days), dueAt: daysLater(t, t.dueAt, days),
      })));
      undos.push(...subtasks.map((t) => this.undoOf("tasks", t)));
    }
    // Undo: the series goes back to this occurrence and the completed copy goes away.
    return () => {
      for (const undo of undos) undo();
      this.takeBack([id]);
    };
  }

  /** Undoes a [duplicate] (or any other task just made): it goes without a trace in the trash. */
  uncreate(taskId: string): void {
    this.takeBack([taskId]);
  }

  /** Moves the task and its subtasks to the trash; returns how to undo it. */
  delete(task: Task): () => void {
    const rows = this.store.all("tasks").filter((t) => (t.id === task.id || t.parentId === task.id) && !t.deleted);
    this.store.put("tasks", ...rows.map((t) => ({ ...t, deleted: 1 as const })));
    return () => {
      const back = rows.map((t) => ({ ...(this.store.get("tasks", t.id) ?? t), deleted: 0 as const }));
      if (back.length) this.store.put("tasks", ...back);
    };
  }

  /** Back from the trash, with the subtasks deleted with it; into Inbox if its list is gone too. */
  restore(task: Task): void {
    const list = this.store.get("task_lists", task.listId);
    const lost = !list || !!list.deleted;
    const rows = this.store.all("tasks").filter((t) =>
      t.id === task.id || (t.parentId === task.id && t.deleted && t.updatedAt >= task.updatedAt - 5_000));
    this.store.put("tasks", ...rows.map((t) => ({ ...t, deleted: 0 as const, ...(lost ? { listId: INBOX_ID, sectionId: null } : {}) })));
  }

  async purge(tasks: Task[]): Promise<void> {
    const ids = new Set(tasks.map((t) => t.id));
    for (const t of this.store.all("tasks")) if (t.parentId && ids.has(t.parentId)) ids.add(t.id);
    await this.store.purge("tasks", [...ids]);
  }

  // --- Subtasks, checklist, tags, reminders ---

  addSubtask(parent: Task, title: string): void {
    this.createTask({ title, listId: parent.listId, parentId: parent.id });
  }

  checklist(taskId: string): ChecklistItem[] {
    return this.store.live("checklist_items").filter((c) => c.taskId === taskId).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  addChecklistItem(taskId: string, title: string): void {
    this.store.put("checklist_items", blank.checklistItem({ taskId, title, sortOrder: this.maxSort("checklist_items", (c) => c.taskId === taskId) + 1 }));
  }

  updateChecklistItem(item: ChecklistItem): void {
    this.store.put("checklist_items", item);
  }

  deleteChecklistItem(item: ChecklistItem): void {
    this.store.put("checklist_items", { ...item, deleted: 1 });
  }

  tagNames(taskId: string): string[] {
    const links = this.store.live("task_tags").filter((l) => l.taskId === taskId);
    return links.map((l) => this.store.get("tags", l.tagId)).filter((t) => t && !t.deleted).map((t) => t!.name);
  }

  /** The task's tags become exactly [names] (created when new, matched without case). */
  setTags(taskId: string, names: string[]): void {
    const tags = this.store.live("tags");
    const wanted = new Set<string>();
    for (const raw of names) {
      const name = raw.trim().replace(/^#/, "").trim();
      if (!name) continue;
      let tag = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (!tag) {
        [tag] = this.store.put("tags", blank.tag({ name }));
        tags.push(tag);
      }
      wanted.add(tag.id);
    }
    const links = this.store.all("task_tags").filter((l) => l.taskId === taskId);
    const changes = [];
    for (const l of links) {
      const keep = wanted.has(l.tagId);
      if (keep === !l.deleted) continue;
      changes.push({ ...l, deleted: keep ? 0 as const : 1 as const });
    }
    for (const id of wanted) if (!links.some((l) => l.tagId === id)) changes.push(blank.taskTag(taskId, id));
    if (changes.length) {
      this.store.put("task_tags", ...changes);
      const task = this.store.get("tasks", taskId);
      if (task) this.update(task);
    }
  }

  updateTag(tag: Tag): void {
    this.store.put("tags", tag);
  }

  /** Removes the tag; its tasks stay. Returns how to undo it. */
  deleteTag(tag: Tag): () => void {
    this.store.put("tags", { ...tag, deleted: 1 });
    return this.undoOf("tags", tag);
  }

  reminders(taskId: string): Reminder[] {
    return this.store.live("reminders").filter((r) => r.taskId === taskId);
  }

  addReminder(taskId: string, offsetMinutes: number, kind: Reminder["kind"] = "NOTIFY"): void {
    if (this.reminders(taskId).some((r) => r.offsetMinutes === offsetMinutes && r.absoluteAt == null)) return;
    this.store.put("reminders", blank.reminder({ taskId, offsetMinutes, kind }));
  }

  deleteReminder(r: Reminder): void {
    this.store.put("reminders", { ...r, deleted: 1 });
  }

  // --- Lists ---

  createList(name: string, color: number | null, folderId: string | null = null): TaskList {
    return this.store.put("task_lists", blank.list({ name, color, folderId, sortOrder: this.maxSort("task_lists") + 1 }))[0];
  }

  updateList(list: TaskList): void {
    this.store.put("task_lists", list);
  }

  /** Deletes the list with its tasks (Inbox stays); returns how to undo it (TaskRepository.restoreList). */
  deleteList(list: TaskList): () => void {
    if (list.isInbox) return () => {};
    const tasks = this.store.all("tasks").filter((t) => t.listId === list.id && !t.deleted);
    if (tasks.length) this.store.put("tasks", ...tasks.map((t) => ({ ...t, deleted: 1 as const })));
    this.store.put("task_lists", { ...list, deleted: 1 });
    return () => {
      this.store.put("task_lists", { ...(this.store.get("task_lists", list.id) ?? list), deleted: 0 });
      const back = tasks.map((t) => ({ ...(this.store.get("tasks", t.id) ?? t), deleted: 0 as const }));
      if (back.length) this.store.put("tasks", ...back);
    };
  }

  // --- Sections (Kanban columns) and folders ---

  sections(listId: string): Section[] {
    return this.store.live("sections").filter((s) => s.listId === listId).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  createSection(listId: string, name: string): Section {
    const max = Math.max(0, ...this.sections(listId).map((s) => s.sortOrder));
    return this.store.put("sections", blank.section({ listId, name, sortOrder: max + 1 }))[0];
  }

  updateSection(section: Section): void {
    this.store.put("sections", section);
  }

  /** The section goes; its tasks stay in the list without a section. */
  deleteSection(section: Section): void {
    const tasks = this.store.all("tasks").filter((t) => t.sectionId === section.id && !t.deleted);
    if (tasks.length) this.store.put("tasks", ...tasks.map((t) => ({ ...t, sectionId: null })));
    this.store.put("sections", { ...section, deleted: 1 });
  }

  moveToSection(task: Task, sectionId: string | null): void {
    if (task.sectionId !== sectionId) this.update({ ...task, sectionId });
  }

  createFolder(name: string): Folder {
    const max = Math.max(0, ...this.store.all("folders").map((f) => f.sortOrder));
    return this.store.put("folders", blank.folder({ name, sortOrder: max + 1 }))[0];
  }

  updateFolder(folder: Folder): void {
    this.store.put("folders", folder);
  }

  /** The folder goes; its lists stay, outside any folder. */
  deleteFolder(folder: Folder): void {
    const lists = this.store.all("task_lists").filter((l) => l.folderId === folder.id && !l.deleted);
    if (lists.length) this.store.put("task_lists", ...lists.map((l) => ({ ...l, folderId: null })));
    this.store.put("folders", { ...folder, deleted: 1 });
  }

  // --- Events ---

  calendar(id: string | null): CalendarLayer | undefined {
    const c = this.store.get("calendars", id ?? PERSONAL_CALENDAR_ID);
    return c && !c.deleted ? c : undefined;
  }

  createCalendar(name: string, color: number, defaultReminder: number | null = 30, defaultAllDayReminder: number | null = 24 * 60): CalendarLayer {
    const max = Math.max(0, ...this.store.all("calendars").map((c) => c.sortOrder));
    return this.store.put("calendars", blank.calendar({ name, color, defaultReminder, defaultAllDayReminder, sortOrder: max + 1 }))[0];
  }

  updateCalendar(calendar: CalendarLayer): void {
    this.store.put("calendars", calendar);
  }

  /** Removes a calendar with its events (they go to the trash; TaskRepository.deleteCalendar). Returns how to undo it. */
  deleteCalendar(calendar: CalendarLayer): () => void {
    if (calendar.id === PERSONAL_CALENDAR_ID) return () => {};
    const events = this.store.all("tasks").filter((t) => t.isEvent && t.calendarId === calendar.id && !t.deleted);
    if (events.length) this.store.put("tasks", ...events.map((t) => ({ ...t, deleted: 1 as const })));
    this.store.put("calendars", { ...calendar, deleted: 1 });
    return () => {
      this.store.put("calendars", { ...(this.store.get("calendars", calendar.id) ?? calendar), deleted: 0 });
      const back = events.map((t) => ({ ...(this.store.get("tasks", t.id) ?? t), deleted: 0 as const }));
      if (back.length) this.store.put("tasks", ...back);
    };
  }

  /** Reminders a new event gets from its calendar: before the start, or at the all-day time. */
  defaultReminders(calendarId: string | null, allDay: boolean): ReminderSpec[] {
    const cal = this.calendar(calendarId);
    const offset = allDay ? cal?.defaultAllDayReminder : cal?.defaultReminder;
    return offset != null ? [{ offsetMinutes: offset, kind: "NOTIFY" }] : [];
  }

  /** A new event gets its calendar's default reminder (TaskRepository.defaultReminders). */
  createEvent(event: Partial<Task>): Task {
    const task = this.createTask({ ...event, isEvent: 1 });
    for (const r of this.defaultReminders(task.calendarId, !!task.isAllDay)) this.addReminder(task.id, r.offsetMinutes, r.kind);
    return task;
  }

  /** Makes the task's reminders exactly [wanted]: removes the others, adds the missing ones. */
  setReminders(taskId: string, wanted: ReminderSpec[]): void {
    const current = this.reminders(taskId).filter((r) => r.absoluteAt == null);
    const same = (r: Reminder, w: ReminderSpec) => r.offsetMinutes === w.offsetMinutes && r.kind === w.kind;
    const gone = current.filter((r) => !wanted.some((w) => same(r, w)));
    if (gone.length) this.store.put("reminders", ...gone.map((r) => ({ ...r, deleted: 1 as const })));
    const added = wanted.filter((w, i) => !current.some((r) => same(r, w)) && wanted.findIndex((x) => x.offsetMinutes === w.offsetMinutes && x.kind === w.kind) === i);
    if (added.length) this.store.put("reminders", ...added.map((w) => blank.reminder({ taskId, offsetMinutes: w.offsetMinutes, kind: w.kind })));
  }

  /**
   * Saves an event from the editor (TaskRepository.saveEvent): a new one ([master] null), or the
   * occurrence of [master] due on [occurrence] for the [scope] the user chose. Rows the change
   * creates get [reminders]; a changed series gets them too. Returns the id of the row that now
   * holds the edited occurrence; [undone] gets how to undo it.
   */
  saveEvent(edited: Task, reminders: ReminderSpec[], master?: Task, occurrence?: LocalDate, scope: SeriesScope = "ALL", undone?: (undo: () => void) => void): string {
    if (!master) {
      const [created] = this.store.put("tasks", { ...edited, sortOrder: this.maxSort("tasks") + 1 });
      this.setReminders(created.id, reminders);
      undone?.(() => this.takeBack([created.id]));
      return created.id;
    }
    const before = this.store.get("tasks", master.id) ?? master;
    const hadReminders = this.reminders(master.id).filter((r) => r.absoluteAt == null).map((r) => ({ offsetMinutes: r.offsetMinutes ?? 0, kind: r.kind }));
    const createdIds: string[] = [];
    const change = editSeries(master, occurrence ?? dueDay(master) ?? todayDate(), edited, scope, now());
    let resultId = edited.id;
    for (const row of change.save) {
      if (!this.store.get("tasks", row.id)) {
        this.store.put("tasks", { ...row, sortOrder: this.maxSort("tasks") + 1 });
        this.setReminders(row.id, reminders);
        createdIds.push(row.id);
        resultId = row.id;
      } else {
        this.store.put("tasks", row);
        if (row.id === edited.id && (scope === "ALL" || master.repeatRule == null)) this.setReminders(row.id, reminders);
      }
    }
    if (master.repeatRule == null || scope === "ALL") resultId = master.id;
    const undo = this.undoOf("tasks", before);
    undone?.(() => {
      this.takeBack(createdIds);
      undo();
      if (!createdIds.length) this.setReminders(master.id, hadReminders);
    });
    return resultId;
  }

  /**
   * Deletes the occurrence of [master] due on [occurrence] for [scope] (TaskRepository.deleteEvent);
   * a deleted series takes the occurrences moved out of it along. Returns how to undo it.
   */
  deleteEvent(master: Task, occurrence: LocalDate, scope: SeriesScope): () => void {
    const change = deleteFromSeries(master, occurrence, scope);
    const before = this.store.get("tasks", master.id) ?? master;
    for (const row of change.save) this.store.put("tasks", row);
    const undo = change.save.length ? this.undoOf("tasks", before) : null;
    const ids = new Set(change.delete);
    const rows = this.store.all("tasks").filter((t) => !t.deleted &&
      (ids.has(t.id) || (t.seriesId != null && ids.has(t.seriesId) && (!!t.isEvent || t.status === "OPEN")) || (t.parentId != null && ids.has(t.parentId))));
    if (rows.length) this.store.put("tasks", ...rows.map((t) => ({ ...t, deleted: 1 as const })));
    return () => {
      const back = rows.map((r) => ({ ...(this.store.get("tasks", r.id) ?? r), deleted: 0 as const }));
      if (back.length) this.store.put("tasks", ...back);
      undo?.();
    };
  }

  /**
   * Moves the occurrence of the repeating task [master] due on [occurrence] to where [edited] has it,
   * for [scope] (TaskRepository.moveOccurrence). A row this creates is a task like the series: with
   * its reminders, tags, checklist and subtasks. Returns how to undo it.
   */
  moveOccurrence(master: Task, occurrence: LocalDate, edited: Task, scope: SeriesScope): () => void {
    // The nearest occurrence takes what is already ticked along; the series starts the next one afresh.
    const nearest = scope === "ONE" && occurrence === dueDay(master);
    const before = this.store.get("tasks", master.id) ?? master;
    const change = editSeries(master, occurrence, edited, scope, now());
    const created: string[] = [];
    for (const row of change.save) {
      const isNew = !this.store.get("tasks", row.id);
      this.store.put("tasks", row);
      if (isNew) {
        created.push(row.id);
        this.copyParts(master.id, row.id, nearest);
      }
    }
    // As with any task that gets a time: a reminder at that time.
    const moved = change.save[change.save.length - 1];
    if (master.isAllDay && !moved.isAllDay && !this.reminders(moved.id).length) this.addReminder(moved.id, 0);
    const undo = this.undoOf("tasks", before);
    const ticked = nearest && created.length ? this.checklist(master.id).filter((c) => c.checked) : [];
    if (ticked.length) this.store.put("checklist_items", ...ticked.map((c) => ({ ...c, checked: 0 as const })));
    return () => {
      this.takeBack(created);
      undo();
      if (ticked.length) this.store.put("checklist_items", ...ticked.map((c) => ({ ...c, updatedAt: this.store.get("checklist_items", c.id)?.updatedAt ?? c.updatedAt })));
    };
  }

  /** Gives the new task [to] the reminders, tags, checklist and subtasks of [from]; the dates of subtasks stay with the originals. */
  private copyParts(from: string, to: string, keepTicks: boolean): void {
    this.setReminders(to, this.reminders(from).filter((r) => r.absoluteAt == null).map((r) => ({ offsetMinutes: r.offsetMinutes ?? 0, kind: r.kind })));
    const tags = this.tagNames(from);
    if (tags.length) this.setTags(to, tags);
    const items = this.checklist(from);
    if (items.length) {
      this.store.put("checklist_items", ...items.map((c) =>
        blank.checklistItem({ taskId: to, title: c.title, sortOrder: c.sortOrder, checked: keepTicks ? c.checked : 0 })));
    }
    const at = now();
    const subs = this.store.live("tasks").filter((t) => t.parentId === from);
    if (subs.length) {
      this.store.put("tasks", ...subs.map((t) => ({
        ...t, id: newId(), parentId: to, startAt: null, dueAt: null, isAllDay: 0 as const, timeZone: null, repeatRule: null, exDates: null,
        ...(keepTicks ? {} : { status: "OPEN" as const, completedAt: null }), createdAt: at, updatedAt: at,
      })));
    }
  }

  /**
   * Stores what an .ics file holds; an entry seen before (same UID, or one saved from here) is
   * updated: what a file can't say (its list, colour, priority...) stays (Ics.import). Returns how many.
   */
  importIcs(items: IcsItem[], calendarId: string | null): number {
    for (const item of items) {
      const read = item.task;
      const existing = this.store.get("tasks", read.id);
      const specs = item.reminders.map((m) => ({ offsetMinutes: m, kind: "NOTIFY" as const }));
      if (!existing) {
        const task: Task = { ...read, calendarId: read.isEvent ? calendarId : null };
        if (task.isEvent) this.saveEvent(task, specs);
        else {
          this.createTask(task);
          for (const m of item.reminders) this.addReminder(task.id, m);
        }
        continue;
      }
      const had = this.reminders(existing.id).filter((r) => r.absoluteAt == null).map((r) => ({ offsetMinutes: r.offsetMinutes ?? 0, kind: r.kind }));
      const minutes = (list: number[]) => [...new Set(list)].sort((a, b) => a - b).join();
      const sameReminders = minutes(item.reminders) === minutes(had.map((r) => r.offsetMinutes));
      const task = importedOver(existing, read);
      if (task === existing && (sameReminders || !existing.isEvent)) continue;
      // Stored as it is: saveEvent is for one occurrence changed in the editor.
      this.update(task);
      if (existing.isEvent && !sameReminders) this.setReminders(existing.id, specs);
    }
    return items.length;
  }

  /** A copy of the task (an event as it is on [occurrence] when given), with its reminders, tags, checklist and subtasks. */
  duplicate(task: Task, occurrence?: LocalDate): Task {
    const source = occurrence && task.repeatRule ? { ...atOccurrence(task, occurrence), repeatRule: null, exDates: null } : task;
    const at = now();
    const [copy] = this.store.put("tasks", {
      ...source, id: newId(), status: "OPEN", completedAt: null, seriesId: null, sortOrder: this.maxSort("tasks") + 1, createdAt: at, updatedAt: at,
    });
    this.copyParts(task.id, copy.id, false);
    return copy;
  }

  // --- Habits ---

  saveHabit(habit: Habit, isNew: boolean): void {
    this.store.put("habits", isNew ? { ...habit, sortOrder: this.maxSort("habits") + 1 } : habit);
  }

  deleteHabit(habit: Habit): void {
    this.store.put("habits", { ...habit, deleted: 1 });
  }

  /** The habit's count on [day]; check-ins are one per habit and day (the newest wins). */
  checkIn(habitId: string, day: LocalDate) {
    const epochDay = toEpochDay(day);
    return this.store.all("habit_checkins")
      .filter((c) => c.habitId === habitId && c.day === epochDay)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }

  setCount(habitId: string, day: LocalDate, count: number): void {
    const existing = this.checkIn(habitId, day);
    this.store.put("habit_checkins", existing
      ? { ...existing, count, deleted: 0 }
      : blank.checkIn({ habitId, day: toEpochDay(day), count }));
  }

  // --- Focus ---

  /**
   * A finished focus. Its id comes from its start, so the same pomodoro finishing in two tabs at
   * once is one session, not two.
   */
  recordFocus(startedAt: number, endedAt: number, taskId: string | null): void {
    const id = nameUuid(`focus:${startedAt}`);
    if (this.store.get("focus_sessions", id)) return;
    this.store.put("focus_sessions", blank.focus({ id, startedAt, endedAt, taskId, kind: "FOCUS" }));
  }
}
