import { useEffect, useMemo, useState } from "react";
import { dayOfWeek, plusDays } from "../core/date";
import { localDateOf } from "../domain/dates";
import { dayRange, focusMinutesPerDay } from "../domain/stats";
import { isDone } from "../domain/tasks";
import { Dialog } from "./common";
import { useData, useToday } from "./context";
import { type Phase, type Settings, LABELS, clock, leftOf, next, setSettings, setTimer, startTimer, totalOf, useTimer } from "./focusTimer";
import { WEEKDAYS_SHORT, formatDayMonth } from "./format";
import { Icon } from "./icons";
import { BarChart } from "./StatsView";

export function FocusView({ onStats }: { onStats: () => void }) {
  const { store } = useData();
  const today = useToday();
  const { timer, settings: s } = useTimer();
  const [editing, setEditing] = useState(false);
  const [, tick] = useState(0);

  const total = totalOf(timer, s);
  const left = leftOf(timer, s);

  useEffect(() => {
    if (timer.status !== "RUNNING") return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [timer.status]);

  const start = () => startTimer();
  const pause = () => setTimer({ ...timer, status: "PAUSED", remainingMs: left });
  const resume = () => setTimer({ ...timer, status: "RUNNING", endAt: Date.now() + timer.remainingMs });
  // Reset writes nothing: only a full timer counts (as in the app since 2.4).
  const reset = () => setTimer({ ...timer, status: "IDLE", endAt: 0, remainingMs: 0 });
  const skip = () => setTimer(next(timer, s));

  const weekStart = plusDays(today, -6);
  const stats = useMemo(() => {
    const sessions = store.live("focus_sessions").filter((x) => x.kind === "FOCUS");
    const todays = sessions.filter((x) => localDateOf(x.startedAt) === today);
    return {
      count: todays.length,
      minutes: Math.floor(todays.reduce((a, x) => a + x.durationMs, 0) / 60_000),
      week: focusMinutesPerDay(sessions, weekStart, 7),
    };
  }, [store.version, today]); // eslint-disable-line react-hooks/exhaustive-deps

  const tasks = store.live("tasks").filter((t) => t.id === timer.taskId || (!isDone(t) && !t.isEvent && !t.parentId && t.displayMode !== "COUNTDOWN"))
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
  const progress = 1 - left / total;
  const r = 110, c = 2 * Math.PI * r;
  const week = dayRange(weekStart, 7);

  return (
    <>
      <div className="main-head">
        <h1>Фокус</h1>
        <div className="spacer" />
        <button className="icon-btn" title="Настройки таймера" aria-label="Настройки таймера" onClick={() => setEditing(true)}><Icon name="settings" /></button>
      </div>
      <div className="main-body">
        <div className="focus-box">
          <div className="seg">
            {(["FOCUS", "SHORT_BREAK", "LONG_BREAK"] as Phase[]).map((p) => (
              <button key={p} className={timer.phase === p ? "on" : ""} disabled={timer.status !== "IDLE" && timer.phase !== p}
                onClick={() => timer.status === "IDLE" && setTimer({ ...timer, phase: p })}>{LABELS[p]}</button>
            ))}
          </div>
          <div className="ring">
            <svg width="240" height="240" viewBox="0 0 240 240">
              <circle cx="120" cy="120" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="10" />
              <circle cx="120" cy="120" r={r} fill="none" stroke="var(--primary)" strokeWidth="10" strokeLinecap="round"
                strokeDasharray={c} strokeDashoffset={c * (1 - progress)} transform="rotate(-90 120 120)" />
            </svg>
            <div className="time">
              {clock(left)}
              <span className="muted small">{timer.status === "RUNNING" ? LABELS[timer.phase] : timer.status === "PAUSED" ? "Пауза" : "Готов к старту"}</span>
            </div>
          </div>
          <select className="field" style={{ width: "min(360px, 100%)" }} value={timer.taskId ?? ""} aria-label="Задача"
            onChange={(e) => setTimer({ ...timer, taskId: e.target.value || null })}>
            <option value="">Без задачи</option>
            {tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
          <div style={{ display: "flex", gap: 10 }}>
            {timer.status === "IDLE" && <>
              <button className="btn primary" onClick={start}><Icon name="play" size={18} />Старт</button>
              <button className="btn" onClick={skip}>Пропустить</button>
            </>}
            {timer.status === "RUNNING" && <>
              <button className="btn primary" onClick={pause}><Icon name="pause" size={18} />Стоп</button>
              <button className="btn" onClick={reset}><Icon name="stop" size={18} />Сбросить</button>
            </>}
            {timer.status === "PAUSED" && <>
              <button className="btn primary" onClick={resume}><Icon name="play" size={18} />Продолжить</button>
              <button className="btn" onClick={reset}><Icon name="stop" size={18} />Сбросить</button>
            </>}
          </div>
          {timer.phase === "FOCUS" && timer.status !== "IDLE" && <div className="muted small">Помидор засчитается, когда таймер дойдёт до конца</div>}
          <div className="card-box" style={{ width: "min(520px, 100%)" }}>
            <div className="chart-title">Статистика</div>
            <div className="stats tiles">
              <div><b>{stats.count} 🍅</b><span className="muted small">сегодня</span></div>
              <div><b>{stats.minutes}</b><span className="muted small">минут сегодня</span></div>
            </div>
            <div className="muted small">Минуты фокуса за 7 дней</div>
            <BarChart values={stats.week} labels={week.map((d) => WEEKDAYS_SHORT[dayOfWeek(d) - 1])}
              titles={week.map(formatDayMonth)} current={6} text={(m) => `${m} мин`} />
            <button className="btn ghost" style={{ marginLeft: "auto", display: "flex" }} onClick={onStats}>Вся статистика</button>
          </div>
        </div>
      </div>
      {editing && <SettingsDialog initial={s} onClose={() => setEditing(false)} onSave={(v) => { setSettings(v); setEditing(false); }} />}
    </>
  );
}

function SettingsDialog({ initial, onSave, onClose }: { initial: Settings; onSave: (s: Settings) => void; onClose: () => void }) {
  const [s, set] = useState(initial);
  const stepper = (label: string, key: "focusMin" | "shortMin" | "longMin" | "longEvery", min: number, max: number, step: number) => (
    <div className="prop">
      <span style={{ flex: 1 }}>{label}</span>
      <button className="btn" aria-label={`${label}: меньше`} onClick={() => set({ ...s, [key]: Math.max(min, s[key] - step) })}>−</button>
      <b style={{ minWidth: 28, textAlign: "center" }}>{s[key]}</b>
      <button className="btn" aria-label={`${label}: больше`} onClick={() => set({ ...s, [key]: Math.min(max, s[key] + step) })}>+</button>
    </div>
  );
  return (
    <Dialog title="Таймер" onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Отмена</button>
      <button className="btn primary" onClick={() => onSave(s)}>Сохранить</button>
    </>}>
      <div className="form">
        {stepper("Фокус, мин", "focusMin", 5, 120, 5)}
        {stepper("Перерыв, мин", "shortMin", 1, 30, 1)}
        {stepper("Длинный перерыв, мин", "longMin", 5, 60, 5)}
        {stepper("Длинный после каждых", "longEvery", 2, 8, 1)}
        <label className="row"><input type="checkbox" checked={s.sound} onChange={(e) => set({ ...s, sound: e.target.checked })} />Звук в конце</label>
        <div className="muted small">Идущий таймер дойдёт со своей длиной, новая — со следующего запуска</div>
      </div>
    </Dialog>
  );
}
