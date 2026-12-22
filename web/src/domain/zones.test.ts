import { expect, test } from "vitest";
import { clockIn, zoneChoices, zoneCity, zoneTitle } from "./zones";

test("the second scale shows the hour of the other zone", () => {
  // Saratov is UTC+4, Moscow UTC+3, India UTC+5:30.
  expect(clockIn("2026-12-22", 10 * 60, "Europe/Moscow", "Europe/Saratov")).toBe("09:00");
  expect(clockIn("2026-12-22", 10 * 60, "Asia/Kolkata", "Europe/Saratov")).toBe("11:30");
  // Across midnight, and summer time abroad: New York is UTC−4 in July, UTC−5 in December.
  expect(clockIn("2026-12-22", 2 * 60, "America/New_York", "Europe/Saratov")).toBe("17:00");
  expect(clockIn("2026-07-01", 2 * 60, "America/New_York", "Europe/Saratov")).toBe("18:00");
});

test("zones have Russian names where known", () => {
  expect(zoneCity("Europe/Moscow")).toBe("Москва");
  expect(zoneCity("America/Argentina/Buenos_Aires")).toBe("Buenos Aires");
  expect(zoneTitle("Europe/Moscow", "2026-12-22")).toBe("Москва (GMT+3)");
  expect(zoneChoices()[1]).toBe("Europe/Moscow");
  expect(new Set(zoneChoices()).size).toBe(zoneChoices().length);
});
