import { useEffect, useSyncExternalStore } from "react";
import { useData } from "./context";

/**
 * The state of a pomodoro timer like the app's (pomodoro/PomodoroTimer.kt): focus, short break, a long break
 * after every N focuses. Its state lives in this browser (a reload keeps it running); a focus is
 * counted only when its timer runs to the end, and is then saved as a focus session for statistics.
 */
export type Phase = "FOCUS" | "SHORT_BREAK" | "LONG_BREAK";
export type Status = "IDLE" | "RUNNING" | "PAUSED";

export interface Timer {
  phase: Phase;
  status: Status;
  /** RUNNING: when the phase ends. */
  endAt: number;
  /** PAUSED: time left. */
  remainingMs: number;
  /** When the phase was first started, for the saved session. */
  startedAt: number;
  taskId: string | null;
  /** Focuses finished in the current cycle (for the long break). */
  cycleCount: number;
  /** How long the running phase was set to when it started: new settings are for the next one. */
  totalMs?: number;
}

export interface Settings { focusMin: number; shortMin: number; longMin: number; longEvery: number; sound: boolean }

export const DEFAULTS: Settings = { focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4, sound: true };
const IDLE: Timer = { phase: "FOCUS", status: "IDLE", endAt: 0, remainingMs: 0, startedAt: 0, taskId: null, cycleCount: 0 };
export const LABELS: Record<Phase, string> = { FOCUS: "Фокус", SHORT_BREAK: "Перерыв", LONG_BREAK: "Длинный перерыв" };

export const durationMs = (phase: Phase, s: Settings) => 60_000 * (phase === "FOCUS" ? s.focusMin : phase === "SHORT_BREAK" ? s.shortMin : s.longMin);

/** The phase after [t] (PomodoroTimer.next). */
export function next(t: Timer, s: Settings): Timer {
  if (t.phase === "FOCUS") {
    const cycles = t.cycleCount + 1;
    const long = cycles % Math.max(s.longEvery, 1) === 0;
    return { ...t, phase: long ? "LONG_BREAK" : "SHORT_BREAK", status: "IDLE", endAt: 0, remainingMs: 0, cycleCount: long ? 0 : cycles };
  }
  return { ...t, phase: "FOCUS", status: "IDLE", endAt: 0, remainingMs: 0 };
}

const TIMER_KEY = "tiktak.pomodoro";
const SETTINGS_KEY = "tiktak.pomodoroSettings";

function read<T extends object>(key: string, fallback: T): T {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key) ?? "{}") }; } catch { return fallback; }
}

/** One timer for the whole page (and, through localStorage, for every tab of it). */
let timer = typeof localStorage === "undefined" ? IDLE : read<Timer>(TIMER_KEY, IDLE);
let settings = typeof localStorage === "undefined" ? DEFAULTS : read<Settings>(SETTINGS_KEY, DEFAULTS);
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== TIMER_KEY && e.key !== SETTINGS_KEY && e.key !== null) return;
    timer = read<Timer>(TIMER_KEY, IDLE);
    settings = read<Settings>(SETTINGS_KEY, DEFAULTS);
    changed();
  });
}

export function setTimer(t: Timer): void {
  timer = t;
  try { localStorage.setItem(TIMER_KEY, JSON.stringify(t)); } catch { /* storage refused: it runs until the page closes */ }
  changed();
}

export function setSettings(s: Settings): void {
  settings = s;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* storage refused */ }
  changed();
}

/** Stops the timer and forgets it (another person signs in on this computer). */
export function forgetTimer(): void {
  timer = IDLE;
  settings = DEFAULTS;
  changed();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};

export function useTimer(): { timer: Timer; settings: Settings } {
  return { timer: useSyncExternalStore(subscribe, () => timer), settings: useSyncExternalStore(subscribe, () => settings) };
}

/** The whole length of the phase [t] is in: what it was started with, else what is set now. */
export const totalOf = (t: Timer, s: Settings): number => (t.status !== "IDLE" && t.totalMs ? t.totalMs : durationMs(t.phase, s));
export const leftOf = (t: Timer, s: Settings): number =>
  t.status === "RUNNING" ? Math.max(0, t.endAt - Date.now()) : t.status === "PAUSED" ? t.remainingMs : totalOf(t, s);

export function startTimer(t: Timer = timer): void {
  if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
  unlockSound();
  const now = Date.now();
  const total = durationMs(t.phase, settings);
  setTimer({ ...t, status: "RUNNING", startedAt: now, endAt: now + total, totalMs: total, remainingMs: 0 });
}

/** Starts a focus on a task from outside the timer's screen; a timer already going keeps going, on this task. */
export function focusOn(taskId: string): void {
  if (timer.status === "IDLE") startTimer({ ...timer, phase: "FOCUS", taskId });
  else setTimer({ ...timer, taskId });
}

/**
 * Watches the timer wherever the user is on the site: when a phase is over, a finished focus is saved,
 * said so, and the next phase waits for «Старт». The time left shows in the tab's title.
 */
export function useTimerWatch(): void {
  const { actions, toast } = useData();
  const t = useTimer().timer;
  useEffect(() => {
    if (t.status === "IDLE") return;
    const tick = () => {
      const now = timer, s = settings;
      const left = leftOf(now, s);
      document.title = `${clock(left)} · ${LABELS[now.phase]}`;
      if (now.status !== "RUNNING" || left > 0) return;
      // Another tab may have counted it already: what is stored says so.
      const stored = read<Timer>(TIMER_KEY, IDLE);
      const mine = stored.status === "RUNNING" && stored.startedAt === now.startedAt;
      if (now.phase === "FOCUS") actions.recordFocus(now.startedAt, now.startedAt + totalOf(now, s), now.taskId);
      toast({ text: now.phase === "FOCUS" ? "Помидор засчитан — пора отдохнуть" : "Перерыв окончен" });
      if (mine) finished(now.phase, s.sound);
      setTimer(mine ? next(now, s) : stored);
    };
    tick();
    const id = setInterval(tick, 500);
    return () => {
      clearInterval(id);
      document.title = "Tik Tak";
    };
  }, [t, actions, toast]);
}

export function clock(ms: number): string {
  const sec = Math.ceil(ms / 1000);
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

let audio: AudioContext | null = null;

/** Browsers play sound only after a click: the context is made on «Старт». */
export function unlockSound() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch { /* no Web Audio */ }
}

/** A notification and three short beeps when a phase ends. */
function finished(phase: Phase, sound: boolean) {
  const [title, body] = phase === "FOCUS" ? ["Фокус завершён", "Пора отдохнуть"] : ["Перерыв окончен", "Можно снова сосредоточиться"];
  try {
    if ("Notification" in window && Notification.permission === "granted") new Notification(title, { body, icon: "./icon-192.png" });
  } catch { /* some browsers only notify from a service worker */ }
  if (!sound || !audio) return;
  try {
    for (let i = 0; i < 3; i++) {
      const at = audio.currentTime + i * 0.35;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.25, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.25);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.3);
    }
  } catch { /* sound is optional */ }
}
