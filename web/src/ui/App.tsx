import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Actions } from "../data/actions";
import { type SessionKeeper, Store } from "../data/store";
import type { LocalDate } from "../core/date";
import { type Session, signIn, signOut, signUp } from "../data/supabase";
import { type FilterKey } from "../domain/tasks";
import { plural } from "../core/repeatText";
import { INBOX_ID, type Task } from "../data/model";
import { CalendarView } from "./CalendarView";
import { type AppContext, Ctx, type Toast, useData, useLocal } from "./context";
import { EntryCard, cardUnsaved } from "./EntryCard";
import { useBack } from "./back";
import { useEscape } from "./common";
import { EventEditor, type EventDraft } from "./EventEditor";
import { FocusView } from "./FocusView";
import { focusOn, forgetTimer, useTimerWatch } from "./focusTimer";
import { HabitsView } from "./HabitsView";
import { Icon } from "./icons";
import { MatrixView } from "./MatrixView";
import { SettingsView, applyTheme } from "./SettingsView";
import { Sidebar } from "./Sidebar";
import { TaskDetail } from "./TaskDetail";
import { TaskListView } from "./TaskListView";
import { TrashView } from "./TrashView";
import { SearchView } from "./SearchView";
import { StatsView } from "./StatsView";
import { SyncButton } from "./SyncButton";
import { useTabReminders } from "./TabReminders";

const SESSION_KEY = "tiktak.session";

function loadSession(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
  } catch {
    return null;
  }
}

function saveSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* storage refused: the session lives until the tab closes */ }
}

/** What this browser remembers of the person who used it; the theme is the computer's. */
function forgetPerson() {
  try {
    for (const name of Object.keys(localStorage)) {
      if (name.startsWith("tiktak.") && name !== "tiktak.theme" && name !== SESSION_KEY) localStorage.removeItem(name);
    }
  } catch { /* no storage */ }
  forgetTimer();
}

const keeper: SessionKeeper = { load: loadSession, save: saveSession };

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession);
  useEffect(() => applyTheme(), []);
  // Signed out, or in as someone else, in another tab: this one follows.
  useEffect(() => {
    const other = (e: StorageEvent) => {
      if (e.key === SESSION_KEY || e.key === null) setSession(loadSession());
    };
    window.addEventListener("storage", other);
    return () => window.removeEventListener("storage", other);
  }, []);
  const onSession = (s: Session | null) => {
    saveSession(s);
    setSession(s);
  };
  if (!session) return <Login onSession={onSession} />;
  return <Workspace key={session.userId} session={session} onSession={onSession} />;
}

function Login({ onSession }: { onSession: (s: Session) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function run(create: boolean) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const s = create ? await signUp(email, password) : await signIn(email, password);
      if (s) onSession(s);
      else setInfo("Аккаунт создан. Подтвердите почту по ссылке из письма и войдите.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="card form" onSubmit={(e) => { e.preventDefault(); void run(false); }}>
        <img src="./icon.svg" width={48} height={48} alt="" />
        <h1>Tik Tak</h1>
        <p className="muted" style={{ margin: "0 0 8px" }}>
          Войдите тем же аккаунтом, что и в приложении на телефоне (Настройки → Синхронизация): задачи, календарь и привычки будут общими.
        </p>
        <input className="field" type="email" placeholder="Почта" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input className="field" type="password" placeholder="Пароль" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        {error && <div className="error-text">{error}</div>}
        {info && <div className="muted">{info}</div>}
        <button className="btn primary" type="submit" disabled={busy} style={{ justifyContent: "center" }}>{busy ? "Вход…" : "Войти"}</button>
        <button className="btn ghost" type="button" disabled={busy || !email || password.length < 6} onClick={() => void run(true)} style={{ justifyContent: "center" }}>
          Создать аккаунт
        </button>
        {(!email || password.length < 6) && <div className="muted small" style={{ textAlign: "center" }}>Для нового аккаунта: почта и пароль от 6 символов</div>}
      </form>
    </div>
  );
}

export type Section = "tasks" | "calendar" | "matrix" | "habits" | "focus" | "trash" | "settings" | "search" | "stats";

const SECTIONS: { key: Section; icon: string; label: string }[] = [
  { key: "tasks", icon: "tasks", label: "Задачи" },
  { key: "calendar", icon: "calendar", label: "Календарь" },
  { key: "matrix", icon: "matrix", label: "Матрица" },
  { key: "habits", icon: "habits", label: "Привычки" },
  { key: "focus", icon: "focus", label: "Фокус" },
  { key: "stats", icon: "stats", label: "Статистика" },
];

function Workspace({ session, onSession }: { session: Session; onSession: (s: Session | null) => void }) {
  const store = useMemo(() => new Store(session, onSession, keeper), []); // eslint-disable-line react-hooks/exhaustive-deps
  const actions = useMemo(() => new Actions(store), [store]);
  const [toast, setToast] = useState<Toast | null>(null);
  useEffect(() => {
    void store.start(() => actions.ensureBasics());
    return () => store.stop();
  }, [store, actions]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(id);
  }, [toast]);
  const ctx: AppContext = useMemo(() => ({ store, actions, toast: setToast }), [store, actions]);

  async function logout() {
    // Edits that have not reached the server yet would be lost with this browser's copy.
    if (store.unsent) await store.sync();
    const n = store.unsent;
    if (n && !confirm(`${n} ${plural(n, "изменение ещё не отправлено", "изменения ещё не отправлены", "изменений ещё не отправлены")} на сервер (нет связи?). Если выйти сейчас, ${n === 1 ? "оно пропадёт" : "они пропадут"}. Всё равно выйти?`)) return;
    store.stop();
    await signOut(loadSession() ?? session);
    await store.clearCache();
    forgetPerson();
    onSession(null);
  }

  return (
    <Ctx.Provider value={ctx}>
      <Shell onLogout={logout} />
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button onClick={() => { toast.undo!(); setToast(null); }}>Отменить</button>}
        </div>
      )}
    </Ctx.Provider>
  );
}

function Shell({ onLogout }: { onLogout: () => Promise<void> }) {
  const { store } = useData();
  const loading = useSyncExternalStore(store.subscribe, () => store.status.state === "loading");
  const [section, setSection] = useLocal<Section>("section", "tasks");
  const [filter, setFilter] = useLocal<FilterKey>("filter", "today");
  const [selected, setSelected] = useState<string | null>(null);
  /** The repeat that was clicked in the calendar, for a task that has several. */
  const [occurrence, setOccurrence] = useState<LocalDate | undefined>();
  useTimerWatch();
  const [event, setEventDraft] = useState<EventDraft | null>(null);
  /** Another event is another card: without its own key it would keep the fields of the one before. */
  const [eventNo, setEventNo] = useState(0);
  const setEvent = (d: EventDraft | null) => {
    setEventDraft(d);
    if (d) setEventNo((n) => n + 1);
  };
  const [preview, setPreview] = useState<Task | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /** The calendar takes the whole width: the rail slides away until its ☰ button calls it back. */
  const [railShown, setRailShown] = useState(false);

  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  /**
   * Events open in a card beside what was clicked. Tasks do too in the calendar, where the day has
   * to stay in view, and in the side panel elsewhere.
   */
  const open = (task: Task, day?: string, at?: DOMRect) => {
    // Something typed is not saved yet: its card asks about it first.
    if (cardUnsaved()) return;
    if (task.isEvent) {
      setSelected(null);
      setEvent({ task, occurrence: day, anchor: at });
    } else {
      setEvent(null);
      if (at) setAnchor(at);
      setOccurrence(day);
      setSelected(task.id);
    }
  };
  const show = (s: Section) => {
    setSection(s);
    setSelected(null);
    setEvent(null);
    setMenuOpen(false);
    setRailShown(false);
  };
  const { left, back } = useBack<Section>(section, show);
  const move = (s: Section) => {
    if (s !== section) left(section);
    show(s);
  };
  const go = (s: Section) => { if (!cardUnsaved()) move(s); };
  // A list or tag deleted elsewhere, or left from another account, is not a place to add tasks to.
  useEffect(() => {
    if (!store.status.lastSyncAt || !filter.includes(":") || filter === `list:${INBOX_ID}`) return;
    const [kind, id] = [filter.slice(0, filter.indexOf(":")), filter.slice(filter.indexOf(":") + 1)];
    const row = kind === "list" ? store.get("task_lists", id) : store.get("tags", id);
    if (!row || row.deleted) setFilter("inbox");
  }, [store.version, filter, loading]); // eslint-disable-line react-hooks/exhaustive-deps
  useEscape(() => setMenuOpen(false), menuOpen);
  const startFocus = (t: Task) => {
    focusOn(t.id);
    go("focus");
  };
  // A copied link: #task=<id> opens that task or event once its record is here (the first sync may still be going).
  const [linked, setLinked] = useState(() => location.hash.match(/^#task=(.+)$/)?.[1] ?? null);
  useEffect(() => {
    const read = () => setLinked(location.hash.match(/^#task=(.+)$/)?.[1] ?? null);
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  useEffect(() => {
    const t = linked ? store.get("tasks", linked) : undefined;
    if (!t) return;
    if (!t.deleted) {
      if (section !== "calendar" && !t.isEvent) go("tasks");
      open(t);
    }
    setLinked(null);
    history.replaceState(history.state, "", location.pathname + location.search);
  }, [linked, store.version]); // eslint-disable-line react-hooks/exhaustive-deps
  useTabReminders((t) => { if (!cardUnsaved()) { go(t.isEvent ? "calendar" : "tasks"); open(t); } });
  const selectedTask = store.get("tasks", selected);
  // A task turned into an event moves to the event editor.
  useEffect(() => {
    if (selectedTask?.isEvent) {
      setEvent({ task: selectedTask });
      setSelected(null);
    }
  }, [selectedTask]);

  if (loading && !store.all("task_lists").length) {
    return <div className="empty"><div className="big">⏳</div>Загружаю ваши задачи…</div>;
  }

  return (
    <div className={`app ${section === "calendar" && !railShown ? "rail-hidden" : ""}`}>
      <nav className="rail" aria-label="Разделы">
        <img className="logo" src="./icon.svg" alt="Tik Tak" />
        {SECTIONS.map((s) => (
          <button key={s.key} className={`icon-btn ${section === s.key ? "active" : ""}`} title={s.label} aria-label={s.label} onClick={() => go(s.key)}>
            <Icon name={s.icon} size={22} />
          </button>
        ))}
        <button className={`icon-btn ${section === "search" ? "active" : ""}`} title="Поиск" aria-label="Поиск" onClick={() => go("search")}>
          <Icon name="search" size={22} />
        </button>
        <div className="spacer rail-extra" />
        <SyncButton />
        <button className={`icon-btn ${section === "settings" ? "active" : ""}`} title="Настройки" aria-label="Настройки" onClick={() => go("settings")}>
          <Icon name="settings" size={22} />
        </button>
      </nav>

      {section === "tasks" && (
        <>
          {menuOpen && <div className="scrim mobile-only" onClick={() => setMenuOpen(false)} />}
          <Sidebar
            open={menuOpen}
            filter={filter}
            onFilter={(f) => { setFilter(f); setSelected(null); setMenuOpen(false); }}
            onTrash={() => go("trash")}
          />
        </>
      )}

      <main className="main">
        {section === "tasks" && <TaskListView filter={filter} selected={selected} onOpen={open} onMenu={() => setMenuOpen(true)} />}
        {section === "calendar" && <CalendarView onOpen={open} onNewEvent={(d) => { if (!cardUnsaved()) { setSelected(null); setEvent(d); } }} onMenu={() => setRailShown((v) => !v)} onSearch={() => go("search")} preview={preview} />}
        {section === "search" && <SearchView onOpen={open} onBack={() => back("tasks")} />}
        {section === "matrix" && <MatrixView selected={selected} onOpen={open} />}
        {section === "habits" && <HabitsView />}
        {section === "focus" && <FocusView onStats={() => go("stats")} />}
        {section === "stats" && <StatsView />}
        {section === "trash" && <TrashView onBack={() => back("tasks")} />}
        {section === "settings" && <SettingsView onLogout={onLogout} />}
      </main>

      {selectedTask && !selectedTask.deleted && !selectedTask.isEvent && (section === "calendar" ? (
        <EntryCard anchor={anchor} label="Задача" onClose={() => setSelected(null)}>
          <TaskDetail key={`${selectedTask.id}:${occurrence ?? ""}`} task={selectedTask} occurrence={occurrence} onClose={() => setSelected(null)} onOpen={(t) => open(t)} onFocus={startFocus} />
        </EntryCard>
      ) : (
        <SidePanel onClose={() => setSelected(null)}>
          <TaskDetail key={selectedTask.id} task={selectedTask} onClose={() => setSelected(null)} onOpen={(t) => open(t)} onFocus={startFocus} />
        </SidePanel>
      ))}
      {event && <EventEditor key={eventNo} draft={event} onPreview={setPreview} onClose={() => setEvent(null)} onTask={(id, at) => { setEvent(null); if (section !== "calendar") move("tasks"); if (at) setAnchor(at); setOccurrence(undefined); setSelected(id); }} />}
    </div>
  );
}

/** The task beside the list; Escape closes it. */
function SidePanel({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  useEscape(onClose);
  return <aside className="detail" aria-label="Задача">{children}</aside>;
}
