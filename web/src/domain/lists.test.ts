import { expect, test } from "vitest";
import { plusDays } from "../core/date";
import { blank, INBOX_ID } from "../data/model";
import { timedDue, todayDate } from "./dates";
import { search } from "./search";
import { isOverdue, listRows, matches, taskDay } from "./tasks";

const today = todayDate(), tomorrow = plusDays(today, 1);

test("a task over midnight belongs to the day it starts", () => {
  const night = blank.task({ title: "Смена", startAt: timedDue(today, 23 * 60).at, dueAt: timedDue(tomorrow, 60).at });
  expect(taskDay(night)).toBe(today);
  expect(matches("today", night, new Set(), today)).toBe(true);
  expect(matches("tomorrow", night, new Set(), today)).toBe(false);
  // After midnight it still goes on; once over, it is late.
  expect(isOverdue(night, timedDue(tomorrow, 30).at, tomorrow)).toBe(false);
  expect(isOverdue(night, timedDue(tomorrow, 90).at, tomorrow)).toBe(true);
});

test("tasks of a deleted list show in the Inbox; dated subtasks in the lists by day only", () => {
  const parent = blank.task({ title: "Ремонт", listId: "gone" });
  const sub = blank.task({ title: "Мастер", parentId: parent.id, dueAt: timedDue(today, 600).at });
  expect(listRows("inbox", [parent, sub], []).map((t) => [t.title, t.listId])).toEqual([["Ремонт", INBOX_ID]]);
  expect(listRows("today", [parent, sub], []).filter((t) => matches("today", t, new Set(), today)).map((t) => t.title)).toEqual(["Мастер"]);
});

test("search doesn't tell е from ё and looks into tags and checklists", () => {
  const tree = blank.task({ title: "Ёлка" }), trip = blank.task({ title: "Поездка" });
  const extra = (t: { id: string }) => (t.id === trip.id ? "#отпуск\nПаспорт" : "");
  const find = (text: string) => search([tree, trip], { text }, today, extra).map((t) => t.title);
  expect(find("елка")).toEqual(["Ёлка"]);
  expect(find("#отпуск")).toEqual(["Поездка"]);
  expect(find("паспорт")).toEqual(["Поездка"]);
});
