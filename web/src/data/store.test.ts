import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Task, blank } from "./model";
import type { RemoteRecord, Session } from "./supabase";

/** Behaves like supabase/schema.sql: an older version never replaces a newer one. */
const server = {
  rows: new Map<string, RemoteRecord>(),
  clock: 0,
  loseAnswer: false,
  upsert(records: RemoteRecord[]) {
    for (const r of records) {
      const old = this.rows.get(`${r.kind}|${r.id}`);
      if (old && r.updatedAt <= old.updatedAt) continue;
      this.rows.set(`${r.kind}|${r.id}`, { kind: r.kind, id: r.id, updatedAt: r.updatedAt, deleted: r.deleted, data: JSON.parse(JSON.stringify(r.data)), serverAt: new Date(Date.UTC(2026, 0, 1) + ++this.clock).toISOString() });
    }
  },
  task: (id: string) => server.rows.get(`tasks|${id}`)?.data as unknown as Task | undefined,
};

vi.mock("./supabase", () => ({
  SyncError: class extends Error { constructor(m: string, public code = 0, public authLost = false) { super(m); } },
  refresh: async (s: Session) => s,
  SyncApi: class {
    async upsert(records: RemoteRecord[]) {
      server.upsert(records);
      if (server.loseAnswer) {
        server.loseAnswer = false;
        throw new Error("no answer");
      }
    }
    async remove(kind: string, ids: string[]) { for (const id of ids) server.rows.delete(`${kind}|${id}`); }
    async stamps() { return [...server.rows.values()].map((r) => ({ kind: r.kind, id: r.id, updatedAt: r.updatedAt })); }
    async pull(since: string | null, limit: number) {
      return [...server.rows.values()].filter((r) => !since || r.serverAt! > since).sort((a, b) => (a.serverAt! < b.serverAt! ? -1 : 1)).slice(0, limit);
    }
  },
}));

const { Store } = await import("./store");
type AStore = InstanceType<typeof Store>;

const session = { userId: "u", email: "", accessToken: "", refreshToken: "", expiresAt: 4e9 } as Session;
const saved = new Map<string, string>();
let writes = 0;
const page = { visibilityState: "visible", on: new Map<string, () => void>() };
const open: AStore[] = [];

async function start(): Promise<AStore> {
  const s = new Store(session, () => {});
  open.push(s);
  await s.start();
  return s;
}

beforeEach(() => {
  server.rows.clear();
  saved.clear();
  writes = 0;
  page.visibilityState = "visible";
  const listen = { addEventListener: (n: string, f: () => void) => page.on.set(n, f), removeEventListener: () => {} };
  vi.stubGlobal("document", { ...listen, get visibilityState() { return page.visibilityState; } });
  vi.stubGlobal("window", listen);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("localStorage", {
    get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null,
    getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { writes++; saved.set(k, v); }, removeItem: (k: string) => saved.delete(k),
  });
});
afterEach(() => {
  for (const s of open.splice(0)) s.stop();
  vi.unstubAllGlobals();
});

const put = (s: AStore, id: string, change: Partial<Task>) => s.put("tasks", { ...(s.get("tasks", id) ?? blank.task({ id })), ...change })[0];
/** Another device changes the row on the server. */
const elsewhere = (id: string, change: Partial<Task>, later = 10) => {
  const data = { ...server.task(id)!, ...change, updatedAt: Date.now() + later };
  server.upsert([{ kind: "tasks", id, updatedAt: data.updatedAt, deleted: !!data.deleted, data: data as unknown as Record<string, unknown> }]);
};

test("an undone edit stays undone when the answer to the first push was lost", async () => {
  const s = await start();
  put(s, "t", { title: "Отчёт" });
  await s.sync();
  put(s, "t", { status: "DONE" });
  server.loseAnswer = true;
  await s.sync();
  expect(server.task("t")!.status).toBe("DONE");
  put(s, "t", { status: "OPEN" });
  await s.sync();
  expect([s.get("tasks", "t")!.status, server.task("t")!.status, s.unsent]).toEqual(["OPEN", "OPEN", 0]);
});

test("a habit ticked twice in two windows is ticked twice", async () => {
  const a = await start(), b = await start();
  const row = (count: number) => ({ id: "c", habitId: "h", day: 1, count, deleted: 0 as const, createdAt: 1, updatedAt: 1 });
  a.put("habits", blank.habit({ id: "h", name: "Вода", goal: 8 }));
  a.put("habit_checkins", row(1));
  await a.sync();
  await b.sync();
  // What one window writes, the other hears at once (BroadcastChannel).
  const tell = (to: AStore, from: AStore) => {
    const pending = [...(from as unknown as { pending: Map<string, unknown> }).pending.values()];
    (to as unknown as { onTab: (e: unknown) => void }).onTab({ data: { type: "put", records: pending } });
  };
  a.put("habit_checkins", { ...a.get("habit_checkins", "c")!, count: 2 });
  tell(b, a);
  await a.sync();
  b.put("habit_checkins", { ...b.get("habit_checkins", "c")!, count: 3 });
  tell(a, b);
  await b.sync();
  await a.sync();
  await b.sync();
  expect([a, b].map((s) => s.get("habit_checkins", "c")!.count)).toEqual([3, 3]);
  expect(server.rows.get("habit_checkins|c")!.data.count).toBe(3);
});

test("what is deleted for good does not come back", async () => {
  const s = await start();
  put(s, "t", { title: "Лишнее" });
  await s.sync();
  put(s, "t", { deleted: 1 });
  await s.sync();
  await s.purge("tasks", ["t"]);
  await s.sync();
  expect([s.get("tasks", "t"), server.task("t")]).toEqual([undefined, undefined]);
});

test("an edit made offline is merged even if the connection returns while the tab is hidden", async () => {
  for (const event of ["online", "visibilitychange"]) {
    const s = await start();
    put(s, event, { title: "Было" });
    await s.sync();
    put(s, event, { title: "С сайта" });
    elsewhere(event, { content: "С телефона" });
    page.visibilityState = "hidden";
    page.on.get(event)!();
    await vi.waitFor(() => expect(s.status.state).toBe("idle"));
    await s.sync();
    expect(server.task(event)).toMatchObject({ title: "С сайта", content: "С телефона" });
    expect(s.unsent).toBe(0);
    page.visibilityState = "visible";
  }
});

test("edits reach the journal before a reload, a big import writes it once", async () => {
  const s = await start();
  await new Promise((r) => setTimeout(r, 0));
  writes = 0;
  for (let i = 0; i < 2_000; i++) put(s, `t${i}`, { title: `Событие ${i}` });
  await Promise.resolve();
  expect(writes).toBe(1);
  expect(JSON.parse([...saved.values()][0]).pending).toHaveLength(2_000);
});

test("two browsers merging different edits with the same third one end up alike, with every edit", async () => {
  const a = await start(), b = await start();
  put(a, "t", { title: "Было" });
  await a.sync();
  await b.sync();
  put(a, "t", { content: "Заметка" });
  put(b, "t", { priority: 3 });
  elsewhere("t", { title: "С телефона" }, 1_000);
  // Both pull before either pushes: each makes its own merge, with one and the same stamp.
  type Inner = { pull(): Promise<void>; push(): Promise<void> };
  const [x, y] = [a, b] as unknown as Inner[];
  await x.pull();
  await y.pull();
  await x.push();
  await y.pull();
  await y.push();
  for (const s of [a, b, a]) await s.sync();
  for (const t of [a.get("tasks", "t"), b.get("tasks", "t"), server.task("t")]) expect(t).toMatchObject({ title: "С телефона", content: "Заметка", priority: 3 });
});
