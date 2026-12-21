import { DateTime } from "luxon";
import type { LocalDate } from "../core/date";
import { todayDate, zone, zoneLabel } from "./dates";

/**
 * Time zones for the second scale of the calendar. Russia's west to east first, then a few often
 * needed abroad, as on the phone (ui/ZonePicker.kt), then every other region zone by offset.
 */
const COMMON: [string, string][] = [
  ["Europe/Kaliningrad", "Калининград"], ["Europe/Moscow", "Москва"], ["Europe/Samara", "Самара"],
  ["Europe/Saratov", "Саратов"], ["Asia/Yekaterinburg", "Екатеринбург"], ["Asia/Omsk", "Омск"],
  ["Asia/Novosibirsk", "Новосибирск"], ["Asia/Krasnoyarsk", "Красноярск"], ["Asia/Irkutsk", "Иркутск"],
  ["Asia/Yakutsk", "Якутск"], ["Asia/Vladivostok", "Владивосток"], ["Asia/Magadan", "Магадан"],
  ["Asia/Kamchatka", "Камчатка"], ["Europe/Minsk", "Минск"], ["Europe/Istanbul", "Стамбул"], ["Asia/Dubai", "Дубай"],
  ["Asia/Tbilisi", "Тбилиси"], ["Asia/Yerevan", "Ереван"], ["Asia/Baku", "Баку"], ["Asia/Almaty", "Алматы"],
  ["Asia/Tashkent", "Ташкент"], ["Asia/Bangkok", "Бангкок"], ["Asia/Shanghai", "Шанхай"], ["Asia/Tokyo", "Токио"],
  ["Europe/London", "Лондон"], ["Europe/Berlin", "Берлин"], ["Europe/Paris", "Париж"],
  ["America/New_York", "Нью-Йорк"], ["America/Los_Angeles", "Лос-Анджелес"],
];
const NAMES = new Map(COMMON);

/** "Москва" for Europe/Moscow, the last part of the id for zones without a Russian name. */
export const zoneCity = (id: string) => NAMES.get(id) ?? id.slice(id.lastIndexOf("/") + 1).replace(/_/g, " ");

/** "Москва (GMT+3)", by today's offset. */
export const zoneTitle = (id: string, day: LocalDate = todayDate()) => `${zoneCity(id)} (${zoneLabel(day, id)})`;

let all: string[] | null = null;
/** Every zone to choose from, common ones first. */
export function zoneChoices(): string[] {
  if (all) return all;
  const known = new Set(NAMES.keys());
  let ids: string[] = [];
  try {
    ids = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch { /* an old browser: the common list is enough */ }
  const now = DateTime.now();
  const rest = ids
    .filter((id) => id.includes("/") && !id.startsWith("Etc/") && !known.has(id))
    .map((id) => ({ id, offset: now.setZone(id).offset }))
    .sort((a, b) => a.offset - b.offset || a.id.localeCompare(b.id))
    .map((x) => x.id);
  all = [...NAMES.keys(), ...rest];
  return all;
}

/** The time in [other] when it is [minute] past midnight of [day] here: the hours of the second scale. */
export function clockIn(day: LocalDate, minute: number, other: string, here: string = zone()): string {
  return DateTime.fromISO(day, { zone: here }).plus({ minutes: minute }).setZone(other).toFormat("HH:mm");
}
