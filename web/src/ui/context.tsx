import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { Actions } from "../data/actions";
import type { Store } from "../data/store";
import type { Task } from "../data/model";
import { dueDay, todayDate } from "../domain/dates";
import { formatDay } from "./format";

export interface Toast {
  text: string;
  undo?: () => void;
}

export interface AppContext {
  store: Store;
  actions: Actions;
  toast: (t: Toast) => void;
}

export const Ctx = createContext<AppContext>(null as unknown as AppContext);

/** The store and actions; the component re-renders whenever the data changes. */
export function useData(): AppContext {
  const ctx = useContext(Ctx);
  useSyncExternalStore(ctx.store.subscribe, () => ctx.store.version);
  return ctx;
}

/**
 * Ticks a task off (or back) and says so, with a way back. Used wherever there is a checkbox, so a
 * repeating task, which just moves to its next day, never seems to do nothing.
 */
export function useDone(): (t: Task, status?: "DONE" | "WONT_DO") => void {
  const { store, actions, toast } = useData();
  return (t, status = "DONE") => {
    if (t.status !== "OPEN") {
      const undo = actions.setDone(t, false);
      return toast({ text: `«${t.title}» снова в работе`, undo });
    }
    const undo = actions.setDone(t, true, status);
    const after = store.get("tasks", t.id);
    const next = after?.status === "OPEN" && after.dueAt !== t.dueAt ? dueDay(after) : null;
    toast({ text: `«${t.title}» ${status === "DONE" ? "выполнена" : "— не буду делать"}${next ? `, следующий раз: ${formatDay(next, todayDate()).toLowerCase()}` : ""}`, undo });
  };
}

/** The state of sync, for the few places that show it (redraws on its every change, unlike [useData]). */
export function useSyncStatus() {
  const ctx = useContext(Ctx);
  return useSyncExternalStore(ctx.store.subscribe, () => ctx.store.status);
}

/** Today's date, updated at midnight (and when the tab comes back). */
export function useToday() {
  const [today, setToday] = useState(todayDate());
  useEffect(() => {
    const tick = () => setToday(todayDate());
    const id = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return today;
}

/** The current time, ticking every [ms]. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** A value remembered in this browser (view choices, not data). */
export function useLocal<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`tiktak.${key}`);
      return raw != null ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try { localStorage.setItem(`tiktak.${key}`, JSON.stringify(v)); } catch { /* storage refused */ }
  };
  return [value, set];
}
