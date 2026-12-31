import { expect, test } from "vitest";
import { plusDays } from "../core/date";
import { allDayDue, dueDay, timedDue, todayDate } from "../domain/dates";
import { matches, nextOccurrence } from "../domain/tasks";
import { Actions } from "./actions";
import { nameUuid, parseIcs, writeIcs } from "./ics";
import { type Kind, type Tables, blank, idOf, inTrash } from "./model";
import type { Rows } from "./store";

/** The rows in memory, the way the page's Store keeps them. */
function memory(): Rows {
  const maps = new Map<Kind, Map<string, unknown>>();
  const map = (k: Kind) => maps.get(k) ?? maps.set(k, new Map()).get(k)!;
  const rows: Rows = {
    get: <K extends Kind>(k: K, id: string | null | undefined) => (id == null ? undefined : map(k).get(id) as Tables[K] | undefined),
    all: <K extends Kind>(k: K) => [...map(k).values()] as Tables[K][],
    live: <K extends Kind>(k: K) => rows.all(k).filter((r) => !(r as { deleted: number }).deleted),
    put: <K extends Kind>(k: K, ...list: Tables[K][]) => {
      for (const r of list) map(k).set(idOf(k, r), r);
      return list;
    },
    seed: <K extends Kind>(k: K, r: Tables[K]) => { if (!map(k).has(idOf(k, r))) map(k).set(idOf(k, r), r); },
    purge: async (k, ids) => { for (const id of ids) map(k).delete(id); },
  };
  return rows;
}

const today = todayDate();

test("a task one won't do leaves the lists, keeps its place in its own list and can come back", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Не сделаю" });
  const undo = actions.setDone(task, true, "WONT_DO");
  const stored = store.get("tasks", task.id)!;
  expect(stored.status).toBe("WONT_DO");
  expect(stored.completedAt).not.toBeNull();
  expect(matches("wontdo", stored, new Set(), today)).toBe(true);
  expect(matches("completed", stored, new Set(), today)).toBe(false);
  undo();
  expect(store.get("tasks", task.id)!.status).toBe("OPEN");
  actions.setDone(store.get("tasks", task.id)!, true, "WONT_DO");
  actions.setDone(store.get("tasks", task.id)!, false);
  expect(store.get("tasks", task.id)!.status).toBe("OPEN");
  expect(store.get("tasks", task.id)!.completedAt).toBeNull();
});

test("moving one repeat of a task takes its parts along, and undo puts the series back", () => {
  const store = memory();
  const actions = new Actions(store);
  const at = (hour: number) => timedDue(today, hour * 60).at;
  const task = actions.createTask({ title: "Зарядка", startAt: at(9), dueAt: at(10), repeatRule: "FREQ=DAILY" }, ["спорт"]);
  actions.addReminder(task.id, 5);
  actions.addChecklistItem(task.id, "Отжимания");
  actions.updateChecklistItem({ ...actions.checklist(task.id)[0], checked: 1 });
  actions.addSubtask(task, "Коврик");
  const master = store.get("tasks", task.id)!;

  const undo = actions.moveOccurrence(master, today, { ...master, startAt: at(11), dueAt: at(12) }, "ONE");
  expect(dueDay(store.get("tasks", task.id)!)).toBe(plusDays(today, 1));
  expect(actions.checklist(task.id)[0].checked).toBe(0);
  const moved = store.live("tasks").find((t) => t.id !== task.id && !t.parentId)!;
  expect([moved.dueAt, moved.repeatRule]).toEqual([at(12), null]);
  expect(actions.reminders(moved.id).map((r) => r.offsetMinutes)).toEqual([5]);
  expect(actions.tagNames(moved.id)).toEqual(["спорт"]);
  expect(actions.checklist(moved.id)[0].checked).toBe(1);
  expect(store.live("tasks").filter((t) => t.parentId === moved.id).map((t) => t.title)).toEqual(["Коврик"]);

  undo();
  expect(store.live("tasks").filter((t) => !t.parentId).map((t) => [t.id, t.dueAt])).toEqual([[task.id, at(10)]]);
  expect(store.live("tasks").filter((t) => t.parentId)).toHaveLength(1);
  expect(actions.checklist(task.id)[0].checked).toBe(1);
});

test("skipping one repeat of a task moves it on and records this one as not done", () => {
  const store = memory();
  const actions = new Actions(store);
  const due = allDayDue(today);
  const task = actions.createTask({ title: "Каждый день", dueAt: due.at, isAllDay: 1, timeZone: due.timeZone, repeatRule: "FREQ=DAILY" });
  actions.setDone(task, true, "WONT_DO");
  const moved = store.get("tasks", task.id)!;
  expect(moved.status).toBe("OPEN");
  expect(dueDay(moved)).toBe(plusDays(today, 1));
  const copy = store.all("tasks").find((t) => t.id !== task.id)!;
  expect(copy.status).toBe("WONT_DO");
  expect(copy.repeatRule).toBeNull();
});

test("a copy is a new open task with the same reminders, tags and checklist", () => {
  const store = memory();
  const actions = new Actions(store);
  const due = timedDue(today, 10 * 60);
  const task = actions.createTask({ title: "Оригинал", dueAt: due.at, timeZone: due.timeZone, status: "DONE", completedAt: 1 }, ["работа"]);
  actions.addReminder(task.id, 15);
  actions.addChecklistItem(task.id, "пункт");
  store.put("checklist_items", { ...actions.checklist(task.id)[0], checked: 1 });
  const copy = actions.duplicate(store.get("tasks", task.id)!);
  expect(copy.id).not.toBe(task.id);
  expect(copy.status).toBe("OPEN");
  expect(actions.tagNames(copy.id)).toEqual(["работа"]);
  expect(actions.reminders(copy.id).map((r) => r.offsetMinutes)).toEqual([15]);
  const items = actions.checklist(copy.id);
  expect(items.map((c) => c.title)).toEqual(["пункт"]);
  expect(items[0].checked).toBe(0);
  expect(items[0].id).not.toBe(actions.checklist(task.id)[0].id);
});

test("blank rows of a section are complete enough to be copied", () => {
  expect(blank.checklistItem({ taskId: "x" }).checked).toBe(0);
});

test("quick add finds a list by its name without the icon", () => {
  const store = memory();
  const actions = new Actions(store);
  const list = actions.createList("🏠 Дом", null, null);
  expect(actions.quickAdd("Полить цветы ~Дом", "inbox")!.listId).toBe(list.id);
  expect(actions.quickAdd("Убрать ~🏠 Дом", "inbox")!.title).toContain("Убрать");
});

const at = (hour: number, day = today) => timedDue(day, hour * 60).at;

test("undoing a tick keeps what was written after it", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Бумаги" });
  const undo = actions.setDone(task, true);
  actions.update({ ...store.get("tasks", task.id)!, content: "адрес" });
  undo();
  const back = store.get("tasks", task.id)!;
  expect([back.status, back.completedAt, back.content]).toEqual(["OPEN", null, "адрес"]);
});

test("a repeating task goes on with open subtasks; its done copy is one on every device and undo leaves no trace", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Уборка", dueAt: at(23), repeatRule: "FREQ=DAILY" }, ["дом"]);
  actions.addSubtask(task, "кухня");
  const sub = store.live("tasks").find((t) => t.parentId === task.id)!;
  actions.setDone(sub, true);
  const undo = actions.setDone(store.get("tasks", task.id)!, true);
  expect(store.get("tasks", sub.id)!.status).toBe("OPEN");
  const copy = store.live("tasks").find((t) => t.status === "DONE")!;
  expect(copy.id).toBe(nameUuid(`done:${task.id}:${at(23)}`));
  expect(actions.tagNames(copy.id)).toEqual(["дом"]);
  undo();
  expect(store.get("tasks", task.id)!.dueAt).toBe(at(23));
  expect(store.get("tasks", sub.id)!.status).toBe("DONE");
  expect(store.all("tasks").filter((t) => t.id === copy.id && (inTrash(t) || !t.deleted))).toEqual([]);
});

test("quick add: a dead list, a range of time, days in a row, a list that isn't there", () => {
  const store = memory();
  const actions = new Actions(store);
  actions.ensureBasics();
  const list = actions.createList("Дача", null);
  actions.deleteList(list);
  expect(actions.quickAdd("Чемодан", `list:${list.id}`)!.listId).toBe("inbox");
  const tomorrow = plusDays(today, 1);
  const meeting = actions.quickAdd("завтра с 15 до 17 совещание", "inbox")!;
  expect([meeting.startAt, meeting.dueAt]).toEqual([at(15, tomorrow), at(17, tomorrow)]);
  expect(meeting.title.toLowerCase()).toBe("совещание");
  expect(actions.quickAdd("Варить яйца 10 минут", "inbox")!.title).toBe("Варить яйца 10 минут");
  expect(actions.quickAdd("врач ~Дом", "inbox")!.title).toBe("врач ~Дом");
});

test("a task that ran to a whole day and back remembers its length", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Врач", startAt: at(15), dueAt: at(15) + 90 * 60_000 });
  actions.setDue(task, allDayDue(today), null);
  expect(actions.lastLength(task.id)).toBe(90);
});

test("the copy of a task has its subtasks; undone, it is not in the trash", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Поездка" });
  actions.addSubtask(task, "Билеты");
  const copy = actions.duplicate(task);
  expect(store.live("tasks").filter((t) => t.parentId === copy.id).map((t) => t.title)).toEqual(["Билеты"]);
  actions.uncreate(copy.id);
  expect(store.live("tasks")).toHaveLength(2);
  expect(store.all("tasks").filter(inTrash)).toEqual([]);
});

test("a deleted tag comes back on the same tasks", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Отчёт" }, ["работа"]);
  const undo = actions.deleteTag(store.live("tags")[0]);
  expect(actions.tagNames(task.id)).toEqual([]);
  undo();
  expect(actions.tagNames(task.id)).toEqual(["работа"]);
});

test("a file of one's own, imported back, changes nothing; an edited one changes just that", () => {
  const store = memory();
  const actions = new Actions(store);
  const due = allDayDue(today).at, at = timedDue(today, 10 * 60).at;
  const made = [
    actions.createTask({ title: "Отчёт", priority: 3, color: 7, listId: "work", dueAt: due, isAllDay: 1 }),
    actions.createTask({ title: "Сдано", status: "DONE", completedAt: 5, dueAt: due, isAllDay: 1 }),
    actions.createTask({ title: "Отпуск", displayMode: "COUNTDOWN", dueAt: at }),
    store.get("tasks", actions.saveEvent(blank.task({ title: "Врач", isEvent: 1, startAt: at, dueAt: at, eventType: "AWAY", calendarId: "c" }), [{ offsetMinutes: 5, kind: "ALARM" }]))!,
  ].map((t) => store.get("tasks", t.id)!);
  const file = writeIcs(made.map((t) => ({ task: t, reminders: actions.reminders(t.id).map((r) => r.offsetMinutes ?? 0) })));
  actions.importIcs(parseIcs(file), null);
  for (const t of made) expect(store.get("tasks", t.id)).toBe(t);
  expect(actions.reminders(made[3].id).map((r) => r.kind)).toEqual(["ALARM"]);

  actions.importIcs(parseIcs(file.replace("SUMMARY:Отчёт", "SUMMARY:Отчёт за год")), null);
  expect(store.get("tasks", made[0].id)).toMatchObject({ title: "Отчёт за год", priority: 3, color: 7, listId: "work", dueAt: due });
});

test("a night shift on Mondays stays on Mondays", () => {
  const actions = new Actions(memory());
  const task = actions.quickAdd("каждый понедельник с 23 до 1 дежурство", "inbox")!;
  const next = nextOccurrence(task, task.dueAt!)!;
  for (const t of [task, next]) expect(new Date(t.startAt!).getDay()).toBe(1);
  // Out of the app and back in it is still on Mondays; moved to the daytime, a shift keeps its weekdays.
  const file = writeIcs([{ task: next, reminders: [] }]);
  expect(file).toContain("RRULE:FREQ=WEEKLY;BYDAY=MO");
  expect(parseIcs(file)[0].task.repeatRule).toBe("FREQ=WEEKLY;BYDAY=TU");
  const store = memory(), other = new Actions(store);
  const shift = other.quickAdd("по будням с 22 до 6 смена", "inbox")!;
  expect(shift.repeatRule).toBe("FREQ=WEEKLY;BYDAY=TU,WE,TH,FR,SA");
  other.setDue(shift, timedDue(plusDays(dueDay(shift)!, -1), 9 * 60), 480);
  expect(store.get("tasks", shift.id)!.repeatRule).toBe("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
});

test("days cancelled in a file are cancelled in the series it is imported over", () => {
  const store = memory();
  const actions = new Actions(store);
  const at = (h: number) => timedDue(today, h * 60).at;
  const id = actions.saveEvent(blank.task({ title: "Урок", isEvent: 1, startAt: at(9), dueAt: at(10), repeatRule: "FREQ=WEEKLY" }), []);
  const ev = store.get("tasks", id)!;
  actions.importIcs(parseIcs(writeIcs([{ task: { ...ev, exDates: plusDays(today, 7) }, reminders: [] }])), null);
  expect(store.get("tasks", id)!.exDates).toBe(plusDays(today, 7));
  actions.importIcs(parseIcs(writeIcs([{ task: ev, reminders: [] }])), null);
  expect(store.get("tasks", id)!.exDates).toBeNull();
});

test("a countdown runs to the start", () => {
  const actions = new Actions(memory());
  const task = actions.quickAdd("Концерт завтра с 19 до 22", "countdowns")!;
  expect([task.startAt, task.dueAt]).toEqual([null, timedDue(plusDays(today, 1), 19 * 60).at]);
});

test("dated subtasks move with the series, and undo brings them back", () => {
  const store = memory();
  const actions = new Actions(store);
  const task = actions.createTask({ title: "Уборка", dueAt: allDayDue(today).at, isAllDay: 1, repeatRule: "FREQ=WEEKLY" });
  const sub = actions.createTask({ title: "Окна", parentId: task.id, dueAt: allDayDue(today).at, isAllDay: 1, status: "DONE", completedAt: 1 });
  const undo = actions.setDone(store.get("tasks", task.id)!, true);
  expect(store.get("tasks", sub.id)!.status).toBe("OPEN");
  expect(dueDay(store.get("tasks", sub.id)!)).toBe(plusDays(today, 7));
  undo();
  expect(store.get("tasks", sub.id)).toMatchObject({ status: "DONE", dueAt: allDayDue(today).at });
});
