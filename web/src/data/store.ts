import { type Kind, KINDS, type Tables, idOf, stampAfter } from "./model";
import { mergeRows, sameRow } from "./merge";
import { type RemoteRecord, type Session, SyncApi, SyncError, refresh } from "./supabase";

/**
 * This browser's copy of the account's records, kept like the app keeps its database
 * (data/sync/SyncEngine.kt): pull what the server stored since the last pull (with a minute of
 * overlap), merge "newer updatedAt wins", push local edits right away. An edit not yet sent keeps
 * the version it was made from: when another device changed the same row meanwhile, the two are
 * merged column by column (merge.ts), so neither edit is lost. A copy and the edits not yet sent are
 * cached in IndexedDB, so the page opens at once and survives going offline; the last second of
 * edits is also in localStorage (the journal), which a reload can't outrun.
 * Other tabs of the same account hear about every edit at once (BroadcastChannel).
 */
export type SyncState = "loading" | "idle" | "syncing" | "offline" | "error";

export interface SyncStatus {
  state: SyncState;
  message?: string;
  lastSyncAt?: number;
  /** Edits not yet on the server. */
  pending: number;
}

const PAGE = 1000;
const BATCH = 500;
const OVERLAP_MS = 60_000;
const POLL_MS = 20_000;
/** How often every record is compared with the server (SyncManager.RECONCILE_EVERY_MS). */
const RECONCILE_MS = 24 * 3_600_000;

type RowMaps = { [K in Kind]: Map<string, Tables[K]> };

const emptyMaps = (): RowMaps => Object.fromEntries(KINDS.map((k) => [k, new Map()])) as unknown as RowMaps;

/** Rows from a backup or an older app may carry true/false: the app's own rows use 0/1. */
export function normalize(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) out[k] = typeof v === "boolean" ? (v ? 1 : 0) : v;
  return out;
}

/** What [Actions] needs from a copy of the records: this page's Store or the Claude connector's (mcp/). */
export interface Rows {
  get<K extends Kind>(kind: K, id: string | null | undefined): Tables[K] | undefined;
  all<K extends Kind>(kind: K): Tables[K][];
  live<K extends Kind>(kind: K): Tables[K][];
  put<K extends Kind>(kind: K, ...rows: Tables[K][]): Tables[K][];
  seed<K extends Kind>(kind: K, row: Tables[K]): void;
  purge(kind: Kind, ids: string[]): Promise<void>;
}

/** Where the signed-in session is kept, shared by the tabs of this browser. */
export interface SessionKeeper {
  load(): Session | null;
  save(s: Session | null): void;
}

/**
 * An edit on its way: [base] is the version it was made from, null for a new row. [sent] are versions
 * of it that may be on the server already (sent with no answer yet, or by another tab): one that comes
 * back with a pull is this browser's own and not another device's edit.
 */
interface PendingEdit extends RemoteRecord { base?: Record<string, unknown> | null; sent?: Record<string, unknown>[] }

/** [more] added to the versions sent before, each once. */
function sentWith(before: Record<string, unknown>[] | undefined, more: Record<string, unknown>[]): Record<string, unknown>[] {
  const out = [...before ?? []];
  for (const m of more) if (!out.some((s) => s.updatedAt === m.updatedAt)) out.push(m);
  return out.slice(-20);
}

/** The later of two versions known to be on the server. */
function laterBase(a: PendingEdit["base"], b: PendingEdit["base"]): Record<string, unknown> | null {
  if (!a || !b) return a ?? b ?? null;
  return Number(a.updatedAt) >= Number(b.updatedAt) ? a : b;
}

interface Journal { pending: PendingEdit[]; deletes: string[] }

type TabMessage = { type: "put"; records: PendingEdit[] } | { type: "purge"; kind: Kind; ids: string[] };

type Row = Record<string, unknown>;

const key = (kind: string, id: string) => `${kind}|${id}`;

export class Store implements Rows {
  private rows: RowMaps = emptyMaps();
  private pending = new Map<string, PendingEdit>();
  /** "kind|id" of records to remove from the server for good. */
  private pendingDeletes = new Set<string>();
  /** Rows removed for good since the page opened, with the stamp they had: a pull under way must not bring them back. */
  private removed = new Map<string, number>();
  private pulledUpTo: string | null = null;
  private reconciledAt = 0;
  private listeners = new Set<() => void>();
  private api: SyncApi;
  private timer: ReturnType<typeof setInterval> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private retryMs = 0;
  private running = false;
  private again = false;
  private stopped = false;
  /** Bumped by start and stop, so a start that was stopped meanwhile does not carry on. */
  private generation = 0;
  /** Signed out: the copy is gone and must not come back. */
  private forgotten = false;
  /** Something changed since the cache was last written. */
  private dirty = false;
  /** Edits not yet in the IndexedDB copy, written to localStorage at once. */
  private unsaved = new Set<string>();
  private unsavedDeletes = new Set<string>();
  /** Journals of earlier pages (as text), dropped once what they hold is in the IndexedDB copy. */
  private adopted = new Map<string, string>();
  private journalDue = false;
  private journalId = Math.random().toString(36).slice(2, 10);
  private refreshing: Promise<Session> | null = null;
  private channel: BroadcastChannel | null = null;
  /** Bumped on every change of the rows; caches below are valid for one revision. */
  private rev = 0;
  private liveCache = new Map<Kind, { rev: number; rows: unknown[] }>();
  private indexCache = new Map<string, { rev: number; map: Map<unknown, unknown[]> }>();
  /**
   * Changes only when the records change: screens that show data redraw, and what they worked out
   * from the data is recalculated, only then. A sync that brought nothing new costs nothing.
   */
  get version(): number {
    return this.rev;
  }

  status: SyncStatus = { state: "loading", pending: 0 };

  constructor(private session: Session, private onSession: (s: Session | null) => void, private keeper?: SessionKeeper) {
    this.api = new SyncApi((force) => this.currentSession(force));
  }

  /**
   * The session, refreshed when it is about to expire. Another tab may have refreshed it first:
   * a refresh token works only once, so its new session is taken instead of refreshing again.
   */
  private async currentSession(force: boolean): Promise<Session> {
    const saved = this.keeper?.load();
    if (saved && saved.userId === this.session.userId && saved.refreshToken !== this.session.refreshToken && saved.expiresAt >= this.session.expiresAt) {
      this.session = saved;
      if (!force || saved.expiresAt - 60 > Date.now() / 1000) return this.session;
    }
    if (!force && this.session.expiresAt - 60 >= Date.now() / 1000) return this.session;
    if (!this.refreshing) {
      const used = this.session;
      this.refreshing = refresh(used)
        .catch((e) => {
          // Lost the race with another tab: its session is the one to use.
          const other = this.keeper?.load();
          if (other && other.userId === used.userId && other.refreshToken !== used.refreshToken) return other;
          throw e;
        })
        .then((s) => {
          this.session = s;
          this.onSession(s);
          return s;
        })
        .finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }

  get userEmail(): string {
    return this.session.email;
  }

  /** Edits not yet on the server (to warn before signing out). */
  get unsent(): number {
    return this.pending.size;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit() {
    for (const l of this.listeners) l();
  }

  /** The rows changed: caches are stale and the IndexedDB copy needs writing. */
  private touch() {
    this.rev++;
    this.dirty = true;
  }

  private setStatus(s: Partial<SyncStatus>) {
    this.status = { ...this.status, ...s, pending: this.pending.size };
    this.emit();
  }

  // --- Reading ---

  get<K extends Kind>(kind: K, id: string | null | undefined): Tables[K] | undefined {
    return id == null ? undefined : this.rows[kind].get(id);
  }

  /** Every row of [kind], deleted ones included (the trash needs them). */
  all<K extends Kind>(kind: K): Tables[K][] {
    return [...this.rows[kind].values()];
  }

  /** Rows of [kind] not deleted (a fresh array: callers may sort it). */
  live<K extends Kind>(kind: K): Tables[K][] {
    let cached = this.liveCache.get(kind);
    if (!cached || cached.rev !== this.rev) {
      cached = { rev: this.rev, rows: this.all(kind).filter((r) => !(r as { deleted: number }).deleted) };
      this.liveCache.set(kind, cached);
    }
    return cached.rows.slice() as Tables[K][];
  }

  /**
   * Live rows of [kind] grouped by [field] (checklist items by taskId, subtasks by parentId...),
   * built once per change, so long lists don't scan every row for every line.
   */
  index<K extends Kind, F extends keyof Tables[K]>(kind: K, field: F): Map<Tables[K][F], Tables[K][]> {
    const name = `${kind}.${String(field)}`;
    let cached = this.indexCache.get(name);
    if (!cached || cached.rev !== this.rev) {
      const map = new Map<unknown, unknown[]>();
      for (const r of this.live(kind)) {
        const v = r[field];
        const list = map.get(v);
        if (list) list.push(r);
        else map.set(v, [r]);
      }
      cached = { rev: this.rev, map };
      this.indexCache.set(name, cached);
    }
    return cached.map as unknown as Map<Tables[K][F], Tables[K][]>;
  }

  // --- Writing ---

  /**
   * Stores edited or new rows and sends them. Each is stamped after the version it replaces, so
   * it wins on every device. [rows] must be complete (see model.ts).
   */
  put<K extends Kind>(kind: K, ...rows: Tables[K][]): Tables[K][] {
    const out: Tables[K][] = [];
    const records: PendingEdit[] = [];
    for (const row of rows) {
      const id = idOf(kind, row);
      const stored = this.rows[kind].get(id) as { updatedAt?: number } | undefined;
      const stamped = { ...row, updatedAt: stampAfter(Math.max(row.updatedAt ?? 0, stored?.updatedAt ?? 0)) } as Tables[K];
      this.rows[kind].set(id, stamped);
      const waiting = this.pending.get(key(kind, id));
      const rec: PendingEdit = {
        kind, id, updatedAt: stamped.updatedAt, deleted: !!(stamped as { deleted: number }).deleted, data: stamped as unknown as Record<string, unknown>,
        base: waiting ? waiting.base ?? null : (stored as Record<string, unknown> | undefined) ?? null,
        // Other tabs heard of the version this one replaces and may have sent it.
        sent: waiting ? sentWith(waiting.sent, [waiting.data]) : undefined,
      };
      this.pending.set(key(kind, id), rec);
      this.unsaved.add(key(kind, id));
      records.push(rec);
      out.push(stamped);
    }
    if (!records.length) return out;
    this.touch();
    this.journalSoon();
    this.tell({ type: "put", records });
    this.setStatus({});
    this.scheduleFlush(300);
    this.scheduleSave();
    return out;
  }

  /**
   * Stores a row only if there is none with its id, keeping its own stamp: the starting rows every
   * device makes alike (Inbox, the personal calendar) are stamped 0, so any real edit wins.
   */
  seed<K extends Kind>(kind: K, row: Tables[K]): void {
    const id = idOf(kind, row);
    if (this.rows[kind].has(id)) return;
    this.rows[kind].set(id, row);
    const rec: RemoteRecord = { kind, id, updatedAt: row.updatedAt, deleted: false, data: row as unknown as Record<string, unknown> };
    this.pending.set(key(kind, id), rec);
    this.touch();
    this.tell({ type: "put", records: [rec] });
    this.setStatus({});
    this.scheduleFlush(300);
    this.scheduleSave();
  }

  /**
   * Removes rows for good, here and on the server (phones keep theirs until they purge them).
   * Offline, the removal waits for the next sync, like an edit.
   */
  async purge(kind: Kind, ids: string[]): Promise<void> {
    if (!ids.length) return;
    this.drop(kind, ids);
    for (const id of ids) {
      this.pendingDeletes.add(key(kind, id));
      this.unsavedDeletes.add(key(kind, id));
    }
    this.journalSoon();
    this.tell({ type: "purge", kind, ids });
    this.setStatus({});
    this.scheduleSave();
    await this.sync();
  }

  private drop(kind: Kind, ids: string[]) {
    for (const id of ids) {
      const row = this.rows[kind].get(id) as { updatedAt?: number } | undefined;
      this.removed.set(key(kind, id), Math.max(row?.updatedAt ?? 0, this.removed.get(key(kind, id)) ?? 0));
      this.rows[kind].delete(id);
      this.pending.delete(key(kind, id));
      this.unsaved.delete(key(kind, id));
    }
    this.touch();
  }

  // --- Other tabs ---

  private tell(msg: TabMessage) {
    try { this.channel?.postMessage(msg); } catch { /* a closed channel: nobody to tell */ }
  }

  /**
   * An edit made in another tab: merged like a pulled record, and kept to send too, in case that
   * tab closes before it does (the server ignores a version it already has).
   */
  private onTab = (e: MessageEvent<TabMessage>) => {
    const msg = e.data;
    if (msg.type === "put") {
      let changed = false;
      for (const rec of msg.records) {
        const map = this.rows[rec.kind as Kind] as Map<string, { updatedAt: number }> | undefined;
        const mine = map?.get(rec.id);
        if (!map || (mine && mine.updatedAt >= rec.updatedAt)) continue;
        map.set(rec.id, rec.data as never);
        this.touch();
        changed = true;
        const waiting = this.pending.get(key(rec.kind, rec.id));
        // That tab sends it too, and what waited here before may be sent from there already.
        this.pending.set(key(rec.kind, rec.id), {
          ...rec, base: waiting ? laterBase(waiting.base, rec.base) : rec.base,
          sent: sentWith(waiting?.sent, [...(waiting ? [waiting.data] : []), ...rec.sent ?? [], rec.data]),
        });
      }
      if (changed) {
        this.setStatus({});
        this.scheduleFlush(5_000);
        this.scheduleSave();
      }
    } else if (msg.type === "purge") {
      this.drop(msg.kind, msg.ids);
      this.setStatus({});
      this.scheduleSave();
    }
  };

  // --- Sync ---

  /** [onReady] runs once the first sync went through (what is on the server is known by then). */
  async start(onReady?: () => void): Promise<void> {
    const generation = ++this.generation;
    this.stopped = false;
    await this.loadCache();
    if (generation !== this.generation) return;
    this.emit();
    try {
      this.channel = new BroadcastChannel(`tiktak:${this.session.userId}`);
      this.channel.onmessage = this.onTab;
    } catch { /* an old browser: tabs sync through the server */ }
    this.timer = setInterval(() => void this.sync(), POLL_MS);
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("online", this.onOnline);
    window.addEventListener("pagehide", this.onHide);
    await this.sync();
    if (this.status.state === "idle" && generation === this.generation) onReady?.();
  }

  stop(): void {
    this.generation++;
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.flushTimer);
    this.channel?.close();
    this.channel = null;
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("pagehide", this.onHide);
    if (this.dirty) void this.saveCache();
  }

  private onVisible = () => {
    if (document.visibilityState === "visible") void this.sync();
    else this.onHide();
  };

  /** Back online, even in the background: nothing is closing, so pull and merge before sending. */
  private onOnline = () => void this.sync();

  /** The tab may be closed next: write the copy now and try to send what is left. */
  private onHide = () => {
    if (this.dirty) void this.saveCache();
    // The page may be gone before an answer comes: send first, ask later.
    if (this.pending.size) void this.sync(true);
  };

  private scheduleFlush(ms: number) {
    if (this.stopped) return;
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => void this.sync(), ms);
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.saveCache();
    }, 1_000);
  }

  /**
   * Pull, then push, so an edit goes out merged with what other devices changed meanwhile; runs one
   * at a time (a request during a run makes one more run).
   */
  async sync(pushFirst = false): Promise<void> {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    if (this.status.state !== "loading") this.setStatus({ state: "syncing" });
    try {
      do {
        this.again = false;
        if (pushFirst) await this.sendAhead();
        await this.pull();
        await this.push();
      } while (this.again && !this.stopped);
      if (Date.now() - this.reconciledAt > RECONCILE_MS) await this.reconcile();
      this.retryMs = 0;
      this.setStatus({ state: "idle", message: undefined, lastSyncAt: Date.now() });
    } catch (e) {
      this.fail(e);
    } finally {
      this.running = false;
      if (this.dirty) this.scheduleSave();
    }
  }

  private fail(e: unknown) {
    const err = e instanceof SyncError ? e : new SyncError(String(e));
    if (err.authLost) {
      // Edits stay in the cache of this account: they go after signing in again.
      if (this.dirty) void this.saveCache();
      this.stop();
      this.onSession(null);
      return;
    }
    const offline = !navigator.onLine || err.code === 0;
    this.setStatus({ state: offline ? "offline" : "error", message: err.message });
    // Try again later, slower each time, up to a minute.
    this.retryMs = Math.min(Math.max(this.retryMs * 2, 5_000), 60_000);
    if (this.pending.size || this.pendingDeletes.size) this.scheduleFlush(this.retryMs);
  }

  /**
   * Sends what waits without pulling first, for a page that may be gone in a moment. The server drops
   * a version older than its own, so the edits stay pending until a pull shows which way it went.
   */
  private async sendAhead() {
    const batch = [...this.pending.values()];
    for (let i = 0; i < batch.length; i += BATCH) {
      this.markSent(batch.slice(i, i + BATCH));
      await this.api.upsert(batch.slice(i, i + BATCH));
    }
  }

  /** Noted before sending: the server may store a version whose answer never comes. */
  private markSent(chunk: PendingEdit[]) {
    for (const rec of chunk) {
      const k = key(rec.kind, rec.id);
      const waiting = this.pending.get(k);
      if (waiting) this.pending.set(k, { ...waiting, sent: sentWith(waiting.sent, [rec.data]) });
    }
    this.dirty = true;
  }

  private async push() {
    if (this.pendingDeletes.size) {
      const byKind = new Map<string, string[]>();
      for (const k of this.pendingDeletes) {
        const i = k.indexOf("|");
        byKind.set(k.slice(0, i), [...(byKind.get(k.slice(0, i)) ?? []), k.slice(i + 1)]);
      }
      for (const [kind, ids] of byKind) {
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100);
          await this.api.remove(kind, chunk);
          for (const id of chunk) this.pendingDeletes.delete(key(kind, id));
        }
      }
      this.dirty = true;
    }
    if (!this.pending.size) return;
    const batch = [...this.pending.values()];
    for (let i = 0; i < batch.length; i += BATCH) {
      const chunk = batch.slice(i, i + BATCH);
      this.markSent(chunk);
      await this.api.upsert(chunk);
      // An edit made while sending stays pending (it has a newer stamp).
      for (const rec of chunk) {
        const k = key(rec.kind, rec.id);
        const waiting = this.pending.get(k);
        if (waiting?.updatedAt === rec.updatedAt) this.pending.delete(k);
        else if (waiting) this.pending.set(k, { ...waiting, base: rec.data, sent: waiting.sent?.filter((s) => Number(s.updatedAt) > rec.updatedAt) });
      }
    }
    this.dirty = true;
    this.setStatus({});
  }

  private async pull() {
    let since = this.pulledUpTo ? new Date(Date.parse(this.pulledUpTo) - OVERLAP_MS).toISOString() : null;
    let newest = this.pulledUpTo;
    let changed = false;
    for (;;) {
      const page = await this.api.pull(since, PAGE);
      for (const rec of page) changed = this.merge(rec) || changed;
      const last = page[page.length - 1]?.serverAt;
      if (last) {
        since = last;
        if (!newest || Date.parse(last) > Date.parse(newest)) newest = last;
      }
      if (page.length < PAGE) break;
    }
    if (newest !== this.pulledUpTo) this.dirty = true;
    this.pulledUpTo = newest;
    if (changed) this.emit();
  }

  /**
   * Compares every record with the server's version (SyncEngine.pushMissing): sends what the
   * server lacks or has older, and forgets deleted rows the server no longer has (another device
   * emptied its trash), so they don't sit in this trash forever.
   */
  private async reconcile() {
    const server = new Map<string, number>();
    for (const s of await this.api.stamps()) server.set(key(s.kind, s.id), s.updatedAt);
    let gone = false;
    for (const kind of KINDS) {
      const forget: string[] = [];
      for (const [id, row] of this.rows[kind]) {
        const k = key(kind, id);
        if (this.pending.has(k)) continue;
        const known = server.get(k);
        const r = row as { updatedAt: number; deleted: number };
        if (known == null && r.deleted) forget.push(id);
        else if (known == null || r.updatedAt > known) {
          this.pending.set(k, { kind, id, updatedAt: r.updatedAt, deleted: !!r.deleted, data: row as unknown as Record<string, unknown> });
        }
      }
      if (forget.length) {
        this.drop(kind, forget);
        gone = true;
      }
    }
    this.reconciledAt = Date.now();
    this.dirty = true;
    if (gone) this.emit();
    if (this.pending.size) await this.push();
  }

  /**
   * Takes a row from the server: the newer version wins, as on the phones. A row with an edit
   * waiting here is merged with it instead, when the server's version is not the one it was made from.
   */
  private merge(rec: RemoteRecord): boolean {
    const kind = rec.kind as Kind;
    const map = this.rows[kind] as Map<string, { updatedAt: number }> | undefined;
    if (!map) return false; // a table this page does not know yet
    const local = map.get(rec.id);
    const k = key(kind, rec.id);
    // Removed for good here: the server just does not know yet.
    if (this.pendingDeletes.has(k) || rec.updatedAt <= (this.removed.get(k) ?? -1)) return false;
    const waiting = this.pending.get(k);
    const remote = normalize(rec.data);
    if (local && waiting) {
      // This browser's own version, stored by the server after all: what waits now was made from it.
      if (waiting.updatedAt === rec.updatedAt && sameRow(waiting.data, remote)) {
        this.pending.delete(k);
        this.dirty = true;
        return false;
      }
      if (waiting.sent?.some((s) => Number(s.updatedAt) === rec.updatedAt && sameRow(s, remote))) {
        this.pending.set(k, { ...waiting, base: laterBase(waiting.base, remote) });
        this.dirty = true;
        return false;
      }
    }
    if (local && waiting?.base) {
      if (rec.updatedAt <= Number(waiting.base.updatedAt) || (rec.updatedAt === local.updatedAt && sameRow(local as Row, remote))) return false;
      const merged = mergeRows(kind, waiting.base, local as unknown as Record<string, unknown>, remote, this.goalOf(kind, remote));
      if (sameRow(merged, remote)) {
        this.pending.delete(k);
        map.set(rec.id, remote as never);
      } else {
        map.set(rec.id, merged as never);
        this.pending.set(k, { kind, id: rec.id, updatedAt: Number(merged.updatedAt), deleted: !!merged.deleted, data: merged, base: remote });
      }
      this.touch();
      return true;
    }
    // Two merges made apart can carry one stamp and differ: the server's version is everybody's.
    if (local && (local.updatedAt > rec.updatedAt || (local.updatedAt === rec.updatedAt && sameRow(local as Row, remote)))) return false;
    map.set(rec.id, remote as never);
    this.pending.delete(k);
    this.touch();
    return true;
  }

  private goalOf(kind: Kind, row: Record<string, unknown>): number {
    return kind === "habit_checkins" ? this.rows.habits.get(String(row.habitId))?.goal ?? 0 : 0;
  }

  // --- Cache (IndexedDB) ---

  private cacheKey() {
    return `account:${this.session.userId}`;
  }

  // --- The journal (localStorage): edits the IndexedDB copy doesn't have yet ---

  private journalPrefix() {
    return `tiktak.journal.${this.session.userId}.`;
  }

  /**
   * The journal is written as soon as the code making the edits is through, before the page can be
   * reloaded: a reload right after an edit finds it there, and a big import writes it once.
   */
  private journalSoon() {
    if (this.journalDue) return;
    this.journalDue = true;
    queueMicrotask(() => {
      this.journalDue = false;
      if (!this.forgotten) this.writeJournal();
    });
  }

  private writeJournal() {
    try {
      const name = this.journalPrefix() + this.journalId;
      const pending = [...this.unsaved].map((k) => this.pending.get(k)).filter((r) => r != null);
      if (!pending.length && !this.unsavedDeletes.size) localStorage.removeItem(name);
      else localStorage.setItem(name, JSON.stringify({ pending, deletes: [...this.unsavedDeletes] } satisfies Journal));
    } catch {
      // Too much for localStorage (a big import) or no storage at all: the copy is written now instead.
      void this.saveCache();
    }
  }

  private readJournals() {
    try {
      const names = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((n) => n?.startsWith(this.journalPrefix()));
      for (const name of names) {
        if (name.endsWith(this.journalId)) continue;
        const text = localStorage.getItem(name);
        if (!text) continue;
        this.adopted.set(name, text);
        const j = JSON.parse(text) as Journal;
        for (const rec of j.pending) {
          const map = this.rows[rec.kind as Kind] as Map<string, { updatedAt: number }> | undefined;
          const mine = map?.get(rec.id);
          if (!map || (mine && mine.updatedAt >= rec.updatedAt)) continue;
          map.set(rec.id, rec.data as never);
          // The page before may have sent it.
          this.pending.set(key(rec.kind, rec.id), { ...rec, sent: sentWith(rec.sent, [rec.data]) });
          this.dirty = true;
        }
        for (const k of j.deletes) {
          const i = k.indexOf("|");
          this.rows[k.slice(0, i) as Kind]?.delete(k.slice(i + 1));
          this.pending.delete(k);
          this.pendingDeletes.add(k);
          this.dirty = true;
        }
        this.rev++;
      }
    } catch { /* unreadable: the copy in IndexedDB is all there is */ }
  }

  private dropAdopted() {
    try {
      for (const [name, text] of this.adopted) if (localStorage.getItem(name) === text) localStorage.removeItem(name);
    } catch { /* no storage */ }
    this.adopted.clear();
  }

  private async loadCache() {
    await this.readCache();
    this.readJournals();
    this.status = { ...this.status, pending: this.pending.size };
    if (this.adopted.size) await this.saveCache();
  }

  private async readCache() {
    const saved = await idbGet<{
      rows: Record<string, [string, unknown][]>; pulledUpTo: string | null; pending: PendingEdit[]; deletes?: string[]; reconciledAt?: number;
    }>(this.cacheKey());
    if (!saved) return;
    // Merged, not replaced: an edit made while the cache was loading is newer and stays.
    for (const kind of KINDS) {
      const map = this.rows[kind] as Map<string, { updatedAt: number }>;
      for (const [id, row] of (saved.rows[kind] ?? []) as [string, { updatedAt: number }][]) {
        const mine = map.get(id);
        if (!mine || mine.updatedAt < row.updatedAt) map.set(id, row);
      }
    }
    this.pulledUpTo = saved.pulledUpTo;
    for (const rec of saved.pending ?? []) {
      const k = key(rec.kind, rec.id);
      if ((this.pending.get(k)?.updatedAt ?? -Infinity) < rec.updatedAt) this.pending.set(k, { ...rec, sent: sentWith(rec.sent, [rec.data]) });
    }
    for (const k of saved.deletes ?? []) this.pendingDeletes.add(k);
    this.reconciledAt = saved.reconciledAt ?? 0;
    this.rev++;
  }

  private async saveCache() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.dirty = false;
    if (this.forgotten) return;
    const written = [...this.unsaved].map((k) => [k, this.pending.get(k)?.updatedAt] as const);
    const removed = [...this.unsavedDeletes];
    const rows = Object.fromEntries(KINDS.map((k) => [k, [...this.rows[k].entries()]]));
    const ok = await idbSet(this.cacheKey(), {
      rows, pulledUpTo: this.pulledUpTo, pending: [...this.pending.values()], deletes: [...this.pendingDeletes], reconciledAt: this.reconciledAt,
    });
    if (!ok || this.forgotten) return;
    for (const [k, at] of written) if (this.pending.get(k)?.updatedAt === at) this.unsaved.delete(k);
    for (const k of removed) this.unsavedDeletes.delete(k);
    if (written.length || removed.length) this.writeJournal();
    this.dropAdopted();
  }

  /** Forgets this browser's copy (on sign-out); nothing is written after that. */
  async clearCache() {
    this.forgotten = true;
    try {
      for (const name of Object.keys(localStorage)) if (name.startsWith(this.journalPrefix())) localStorage.removeItem(name);
    } catch { /* no storage */ }
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.dirty = false;
    await idbSet(this.cacheKey(), undefined);
  }
}

// --- A tiny IndexedDB key-value store ---

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("tiktak", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const req = db.transaction("kv").objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

async function idbSet(key: string, value: unknown): Promise<boolean> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      if (value === undefined) tx.objectStore("kv").delete(key);
      else tx.objectStore("kv").put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    // Private windows may refuse storage: the page still works, just without the cache.
    return false;
  }
}
