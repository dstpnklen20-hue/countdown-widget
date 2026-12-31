import type { Kind } from "./model";

type Row = Record<string, unknown>;

/** Columns that only make sense together: they are taken from one side as a whole. */
const TOGETHER: string[][] = [
  ["startAt", "dueAt", "isAllDay", "timeZone", "startZone", "endZone", "repeatRule", "repeatFrom", "exDates"],
  ["status", "completedAt"],
  ["listId", "sectionId"],
];
/** Columns about the row itself, not its contents. */
const OWN = new Set(["id", "createdAt", "updatedAt"]);

/**
 * One row edited in two places at once: [local] is this browser's edit of [base], [remote] is what
 * another device made of the same version. What only one side changed is kept from that side; what
 * both changed is taken from the newer one. Two counts of a habit on a day add up ([goal]: not past
 * it when neither side is, so two ticks of one habit stay one).
 */
export function mergeRows(kind: Kind, base: Row, local: Row, remote: Row, goal = 0): Row {
  const localNewer = Number(local.updatedAt) >= Number(remote.updatedAt);
  const out: Row = { ...remote };
  const names = new Set([...Object.keys(remote), ...Object.keys(local)]);
  const differs = (a: Row, b: Row, n: string) => (a[n] ?? null) !== (b[n] ?? null);
  const done = new Set<string>();
  for (const n of names) {
    if (OWN.has(n) || done.has(n)) continue;
    const together = TOGETHER.find((g) => g.includes(n)) ?? [n];
    for (const c of together) done.add(c);
    const mine = together.some((c) => differs(local, base, c));
    if (!mine) continue;
    const theirs = together.some((c) => differs(remote, base, c));
    if (kind === "habit_checkins" && n === "count" && theirs) {
      const [b, l, r] = [Number(base.count), Number(local.count), Number(remote.count)];
      out.count = Math.max(0, Math.min(l + r - b, Math.max(goal, l, r)));
      continue;
    }
    if (theirs && !localNewer) continue;
    for (const c of together) if (c in local) out[c] = local[c];
  }
  // Counted from the two, not from the clock: two tabs merging the same edits make the same version.
  out.updatedAt = Math.max(Number(local.updatedAt), Number(remote.updatedAt)) + 1;
  return out;
}

/** Whether the rows say the same thing, their stamps aside. */
export function sameRow(a: Row, b: Row): boolean {
  for (const n of new Set([...Object.keys(a), ...Object.keys(b)])) if (n !== "updatedAt" && (a[n] ?? null) !== (b[n] ?? null)) return false;
  return true;
}
