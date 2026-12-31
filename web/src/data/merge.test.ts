import { expect, test } from "vitest";
import { mergeRows } from "./merge";
import { blank } from "./model";

const base = { ...blank.task({ title: "Посылка", dueAt: 1_000, listId: "l1", sectionId: "s1" }), updatedAt: 100 } as unknown as Record<string, unknown>;

test("different fields edited on two devices are both kept", () => {
  const out = mergeRows("tasks", base, { ...base, priority: 3, updatedAt: 300 }, { ...base, content: "Код 7781", updatedAt: 200 });
  expect([out.priority, out.content, out.title]).toEqual([3, "Код 7781", "Посылка"]);
  expect(Number(out.updatedAt)).toBeGreaterThan(300);
});

test("the same field edited twice is the newer edit's, whichever side it is on", () => {
  const mine = { ...base, title: "Моё", updatedAt: 300 }, theirs = { ...base, title: "Чужое", updatedAt: 200 };
  expect(mergeRows("tasks", base, mine, theirs).title).toBe("Моё");
  expect(mergeRows("tasks", base, { ...mine, updatedAt: 150 }, theirs).title).toBe("Чужое");
});

test("dates go together: a start from one device never meets an end from another", () => {
  const mine = { ...base, startAt: 5_000, dueAt: 6_000, updatedAt: 200 }, theirs = { ...base, dueAt: 9_000, updatedAt: 300 };
  const out = mergeRows("tasks", base, mine, theirs);
  expect([out.startAt, out.dueAt]).toEqual([null, 9_000]);
});

test("counts of a habit add up, not past the goal", () => {
  const row = (count: number, updatedAt: number) => ({ id: "c", habitId: "h", day: 1, count, deleted: 0, createdAt: 1, updatedAt });
  expect(mergeRows("habit_checkins", row(1, 1), row(2, 5), row(3, 4), 8).count).toBe(4);
  expect(mergeRows("habit_checkins", row(0, 1), row(1, 5), row(1, 4), 1).count).toBe(1);
});
