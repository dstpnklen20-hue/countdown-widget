import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type LocalDate, dayOfWeek, formatTime, parts, plusDays } from "../core/date";
import type { Task } from "../data/model";
import { type CalendarEntry, MINUTES_PER_DAY, MIN_BLOCK_MINUTES, isVirtual, layoutBlocks } from "../domain/calendar";
import { epochAt, isoWeek, localTimeOf, zone, zoneLabel } from "../domain/dates";
import { happens, isDone } from "../domain/tasks";
import { Check, useEscape } from "./common";
import { WEEKDAYS_SHORT } from "./format";
import { Icon } from "./icons";
import { FROM_CALENDAR, GRABBED, TASK_DRAG } from "./ArrangePanel";
import { clockIn, zoneCity } from "../domain/zones";

/** Drags on the grid land on 5 minutes, as in the app; with Shift or Alt held, on any minute. */
const SNAP = 5;
const stepOf = (e: { shiftKey: boolean; altKey: boolean }) => (e.shiftKey || e.altKey ? 1 : SNAP);
/** A block dragged with this held is copied, not moved. */
const copyKey = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey;
/** A press that moved less than this is a click: a new event of the usual length, not a tiny range. */
const CLICK_PX = 6;
/** Blocks lower than this show one centred line. */
const SHORT_PX = 28;
/** How near an edge of the grid something held has to be for the grid to scroll. */
const EDGE_PX = 36;
/** All-day entries shown per day before "+N". */
const ALL_DAY_ROWS = 6;
export const DEFAULT_HOUR_PX = 64;
export const MIN_HOUR_PX = 32;
export const MAX_HOUR_PX = 160;
/** The new event while its editor is open: drawn like an entry, not stored. */
export const PREVIEW_ID = "virtual:preview";

/** A plain task (not an event, a countdown or a holiday): it can move between the hours, the all-day row and the panel. */
export const canUnplan = (e: CalendarEntry) => !happens(e.task) && !isVirtual(e.task) && e.task.id !== PREVIEW_ID;

/** The "Распланировать" panel under the pointer, if it is there. */
const panelAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest?.(".arrange") as HTMLElement | null;

export function entryTitle(e: CalendarEntry): string {
  const t = e.parts > 1 ? `${e.task.title} (${e.part}/${e.parts})` : e.task.title;
  if (e.task.parentId) return `↳ ${t}`;
  return e.task.eventType === "FOCUS" ? `◎ ${t}` : t;
}

const midnights = new Map<LocalDate, number>();
function midnight(day: LocalDate): number {
  let at = midnights.get(day);
  if (at == null) {
    if (midnights.size > 800) midnights.clear();
    at = epochAt(day, 0);
    midnights.set(day, at);
  }
  return at;
}

/** End of an entry's part on the clock, to dim what is over. */
export function entryEnd(e: CalendarEntry): number {
  if (e.start == null) return midnight(plusDays(e.date, 1));
  return midnight(e.date) + (e.end ?? e.start) * 60_000;
}

/** Text colour that reads on [css]: dark on yellow, white on purple (textOn in the app). */
export function onColor(css: string): string {
  if (!css.startsWith("#")) return "var(--on-primary)";
  const n = parseInt(css.slice(1), 16);
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 165 ? "#1c1d21" : "#ffffff";
}

/**
 * Colours of a block or chip. What is over, and what is done, is one even pale tone with grey text,
 * whatever its colour was (see `.past` in the styles); [taskMix] is how strong an open task's tint is.
 */
export function blockColors(color: string, filled: boolean, faded: boolean, taskMix: number): React.CSSProperties {
  if (faded) return { "--tint": color } as React.CSSProperties;
  return filled ? { background: color, color: onColor(color) } : { background: `color-mix(in srgb, ${color} ${taskMix}%, var(--bg))`, color: "var(--text)" };
}

export function EntryChip({ e, color, past, onOpen, onToggle, onMenu }: {
  e: CalendarEntry; color: string; past?: boolean; onOpen: (e: CalendarEntry, at?: DOMRect) => void;
  onToggle?: (e: CalendarEntry) => void; onMenu?: (e: CalendarEntry, ev: React.MouseEvent) => void;
}) {
  const t = e.task;
  const filled = happens(t);
  const done = isDone(t) && !t.isEvent;
  return (
    <div role="button" tabIndex={0} draggable={!isVirtual(t)}
      onDragStart={(ev) => {
        // A drag of something else that passes here (selected text) is not this entry.
        if (isVirtual(t) || ev.target !== ev.currentTarget) return ev.preventDefault();
        ev.dataTransfer.clearData();
        ev.dataTransfer.setData(TASK_DRAG, t.id);
        ev.dataTransfer.setData(FROM_CALENDAR, e.occurrence);
        ev.dataTransfer.setData(GRABBED, e.date);
        ev.dataTransfer.effectAllowed = "move";
      }}
      className={`chip-entry ${past || done ? "past" : ""} ${t.eventType === "AWAY" ? "away" : ""} ${t.id === PREVIEW_ID ? "draft" : ""}`}
      style={blockColors(color, filled, !!past || done, 45)}
      onClick={(ev) => { ev.stopPropagation(); onOpen(e, ev.currentTarget.getBoundingClientRect()); }}
      onKeyDown={(ev) => ev.key === "Enter" && onOpen(e, ev.currentTarget.getBoundingClientRect())}
      onContextMenu={(ev) => onMenu?.(e, ev)} title={t.title}>
      {!filled && !e.projected && onToggle && <Check done={isDone(t)} wont={t.status === "WONT_DO"} priority={0} onToggle={() => onToggle(e)} />}
      {t.repeatRule && t.id !== PREVIEW_ID && <Icon name="repeat" size={11} />}
      <span className="chip-text">{e.start != null && !t.isAllDay && <span className="chip-time">{formatTime(e.start)} </span>}{entryTitle(e)}</span>
    </div>
  );
}

interface Drag {
  entry: CalendarEntry;
  /** Move the whole block, or only its end. */
  mode: "move" | "resize";
  x: number;
  y: number;
  dMin: number;
  dDay: number;
  moved: boolean;
  /** Ctrl is held: the block stays, and a copy lands where it is dropped. */
  copy: boolean;
  /** How far the grid was scrolled when the block was picked up: scrolling on the way counts as moving. */
  scroll: number;
}

/** A range being drawn on an empty column with the mouse: a new event of that length. */
interface Draw { day: LocalDate; from: number; to: number; y?: number; /** Where it was begun: it can be drawn down or up from there. */ origin?: number }

/** What a block can do; these keep their identity, so a column redraws only when its own data changes. */
interface BlockActions {
  open: (e: CalendarEntry, at: DOMRect) => void;
  toggle: (e: CalendarEntry) => void;
  menu: (e: CalendarEntry, ev: React.MouseEvent) => void;
  press: (ev: React.PointerEvent, e: CalendarEntry, mode: Drag["mode"]) => void;
  /** A press on the empty part of a column. */
  pressEmpty: (ev: React.PointerEvent, day: LocalDate) => void;
  tapEmpty: (ev: React.MouseEvent, day: LocalDate) => void;
  dragOver: (ev: React.DragEvent, day: LocalDate) => void;
  drop: (ev: React.DragEvent, day: LocalDate) => void;
}

const EMPTY: CalendarEntry[] = [];

/** The all-day row under the pointer: a task dropped there keeps its day and loses its time. */
const allDayAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest?.(".allday-row") as HTMLElement | null;

/** Lights up the panel or the all-day row while a block can be dropped on it. */
function markZone(zone: HTMLElement | null) {
  document.querySelectorAll<HTMLElement>(".arrange, .allday-row").forEach((el) => {
    if (zone === el) el.dataset.drop = "1";
    else delete el.dataset.drop;
  });
}
const wrap = (m: number) => ((m % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;

/** One day's blocks. What it draws depends only on these props, so moving the mouse elsewhere costs nothing. */
const DayColumn = memo(function DayColumn({ day, isToday, list, colorOf, dimPast, now, hourPx, workStart, workEnd, held, ghost, draw, actions }: {
  day: LocalDate; isToday: boolean; list: CalendarEntry[]; colorOf: (t: Task) => string; dimPast: boolean; now: number; hourPx: number;
  /** Working hours, minutes of the day: the time outside them is shaded, as in Google Calendar. */
  workStart: number | null; workEnd: number | null;
  held: CalendarEntry | null; ghost: Drag | null; draw: Draw | null; actions: BlockActions;
}) {
  const placed = useMemo(() => {
    const timed = list.filter((e) => e.start != null);
    return layoutBlocks(timed.map((e) => ({ item: e, start: e.start!, end: Math.max(e.end!, e.start! + 20) }))).sort((a, b) => a.depth - b.depth);
  }, [list]);
  return (
    <div className={`daycol ${isToday ? "today" : ""}`} onPointerDown={(ev) => actions.pressEmpty(ev, day)} onClick={(ev) => actions.tapEmpty(ev, day)}
      onDragOver={(ev) => actions.dragOver(ev, day)} onDrop={(ev) => actions.drop(ev, day)}>
      {workStart != null && workEnd != null && workEnd > workStart && (
        <>
          <div className="offhours" style={{ top: 0, height: (workStart / 60) * hourPx }} />
          <div className="offhours" style={{ top: (workEnd / 60) * hourPx, bottom: 0 }} />
        </>
      )}
      {Array.from({ length: 24 }, (_, h) => <div key={h} className="hourline" style={{ top: h * hourPx }} />)}
      {placed.map((p) => {
        const e = p.item;
        const t = e.task;
        const draft = t.id === PREVIEW_ID;
        const color = colorOf(t);
        const filled = happens(t);
        const done = isDone(t) && !t.isEvent;
        const width = 100 / p.lanes;
        const indent = Math.min(p.depth * 10, 40);
        const top = (p.start / 60) * hourPx;
        const height = Math.max(((p.end - p.start) / 60) * hourPx, 18);
        // Too low for a line with paddings (15 minutes at the usual scale): one line in the middle, the time beside the title.
        const short = height < SHORT_PX;
        const fixed = isVirtual(t);
        const faded = !draft && (done || (dimPast && entryEnd(e) < now));
        return (
          <div key={`${t.id}:${e.occurrence}:${e.part}`} className={`block ${short ? "short" : ""} ${filled ? "" : "task"} ${faded ? "past" : ""} ${t.eventType === "AWAY" ? "away" : ""} ${draft ? "draft" : ""}`}
            style={{
              top, height, left: `calc(${p.lane * width}% + ${indent}px)`, width: `calc(${width}% - ${indent + 2}px)`,
              ...blockColors(color, filled, faded, 55),
              borderLeftColor: faded ? undefined : color,
              opacity: held === e ? 0.35 : e.projected && !filled && !faded ? 0.6 : undefined,
            }}
            role="button" tabIndex={draft ? -1 : 0} aria-label={`${entryTitle(e)}, ${formatTime(e.start!)}–${formatTime(e.end! % MINUTES_PER_DAY)}`}
            onKeyDown={(ev) => { if (ev.key === "Enter" && ev.target === ev.currentTarget) actions.open(e, ev.currentTarget.getBoundingClientRect()); }}
            onPointerDown={(ev) => actions.press(ev, e, "move")}
            onClick={(ev) => { ev.stopPropagation(); actions.open(e, ev.currentTarget.getBoundingClientRect()); }}
            onContextMenu={(ev) => actions.menu(e, ev)} title={t.title}>
            <div className="t">
              {!filled && !fixed && !e.projected && <Check done={isDone(t)} wont={t.status === "WONT_DO"} priority={0} onToggle={() => actions.toggle(e)} />}
              {t.repeatRule && !draft && <Icon name="repeat" size={11} />}
              <span>{entryTitle(e)}{short && <span className="at">{formatTime(e.start!)}</span>}</span>
            </div>
            {height >= 30 && <div className="when">{formatTime(e.start!)}–{formatTime(e.end! % MINUTES_PER_DAY)}{t.location ? ` · ${t.location}` : ""}</div>}
            {!fixed && e.part === e.parts && (
              <div className="resize" onPointerDown={(ev) => actions.press(ev, e, "resize")} onClick={(ev) => ev.stopPropagation()} />
            )}
          </div>
        );
      })}
      {ghost && (() => {
        const s = ghost.mode === "move" ? ghost.entry.start! + ghost.dMin : ghost.entry.start!;
        const end = Math.max(ghost.entry.end! + ghost.dMin, s + MIN_BLOCK_MINUTES);
        const color = colorOf(ghost.entry.task);
        return (
          <div className="block ghost" style={{ top: (s / 60) * hourPx, height: Math.max(((end - s) / 60) * hourPx, 18), left: 0, width: "calc(100% - 2px)", background: color, color: onColor(color) }}>
            <div className="t"><span>{ghost.copy ? `+ ${ghost.entry.task.title}` : ghost.entry.task.title}</span></div>
            <div className="when">{formatTime(wrap(s))}–{formatTime(wrap(end))}</div>
          </div>
        );
      })()}
      {draw && (
        <div className="block ghost" style={{ top: (draw.from / 60) * hourPx, height: ((draw.to - draw.from) / 60) * hourPx, left: 0, width: "calc(100% - 2px)", background: "var(--primary)", color: "var(--on-primary)" }}>
          <div className="when">{formatTime(draw.from)}–{formatTime(draw.to % MINUTES_PER_DAY)}</div>
        </div>
      )}
      {isToday && <div className="nowline" style={{ top: (localTimeOf(now) / 60) * hourPx }} />}
    </div>
  );
});

export function TimeGrid({ days, today, now, entries, colorOf, dimPast, hourPx, setHourPx, dragging, carrying, scaleInfo, secondZone, work, onDay, onNew, onOpen, onToggle, onMenu, onShift, onCopy, onDropTask, onUnplan }: {
  days: LocalDate[]; today: LocalDate; now: number; entries: Map<LocalDate, CalendarEntry[]>; colorOf: (t: Task) => string; dimPast: boolean;
  hourPx: number; setHourPx: (n: number) => void; dragging: React.MutableRefObject<boolean>;
  /** The panel is open: the all-day row stays, as a place to drop a task. */
  carrying: boolean;
  /** The week's number and the time zone above the hours. */
  scaleInfo: boolean;
  /** A second time zone: its hours in a column left of the usual ones. */
  secondZone: string | null;
  /** Working hours (minutes of the day); null when not set. */
  work: { start: number; end: number } | null;
  onDay: (d: LocalDate) => void; onNew: (d: LocalDate, minute: number | null, end?: number, at?: DOMRect) => void; onOpen: (e: CalendarEntry, at?: DOMRect) => void;
  onToggle: (e: CalendarEntry) => void; onMenu: (e: CalendarEntry, ev: React.MouseEvent) => void;
  onShift: (e: CalendarEntry, start: number, end: number) => void;
  /** A block dragged with Ctrl: a copy, [minutes] from it. */
  onCopy: (e: CalendarEntry, minutes: number) => void;
  /** A task dragged from the panel: to a time of [day], or (null) into its all-day row. */
  /** [occurrence] is the day the task was picked up from; empty when it comes from the panel. */
  onDropTask: (taskId: string, day: LocalDate, minute: number | null, occurrence?: LocalDate, grabbed?: LocalDate) => void;
  /** A task block dropped on the "Распланировать" panel: it loses its date. */
  onUnplan: (taskId: string) => void;
}) {
  const [dropAt, setDropAt] = useState<Draw | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [draw, setDraw] = useState<Draw | null>(null);
  const [allDayOpen, setAllDayOpen] = useState(false);
  const lastPointer = useRef("mouse");
  const hourRef = useRef(hourPx);
  hourRef.current = hourPx;
  const setHour = useRef(setHourPx);
  setHour.current = setHourPx;

  // Open at the current hour (an hour above it).
  useEffect(() => {
    scroller.current?.scrollTo({ top: Math.max(0, (Math.floor(localTimeOf(now) / 60) - 1) * hourPx) });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl + wheel (a pinch on a trackpad) changes the scale, like a pinch on the phone; the hour under the pointer stays.
  // The scroll follows in the same frame as the new heights (below): a frame between them showed the blocks
  // in the wrong place, which on a fast wheel looked like trails. Several events in one frame add up.
  const zoomAt = useRef<{ minute: number; y: number } | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const old = hourRef.current;
      const delta = e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      const next = Math.min(Math.max(Math.round(old * Math.exp(-delta * 0.0015)), MIN_HOUR_PX), MAX_HOUR_PX);
      if (next === old) return;
      const y = e.clientY - el.getBoundingClientRect().top;
      zoomAt.current = { minute: zoomAt.current?.minute ?? ((el.scrollTop + y) / old) * 60, y };
      hourRef.current = next;
      setHour.current(next);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  useLayoutEffect(() => {
    const at = zoomAt.current;
    const el = scroller.current;
    zoomAt.current = null;
    if (at && el) el.scrollTop = (at.minute / 60) * hourPx - at.y;
  }, [hourPx]);

  /** Where minutes [from]..[to] of [day] are on the screen: the new event's card opens beside them. */
  const rectOf = (day: LocalDate, from: number, to: number): DOMRect | undefined => {
    const col = grid.current?.querySelectorAll<HTMLElement>(".daycol")[days.indexOf(day)];
    if (!col) return undefined;
    const c = col.getBoundingClientRect();
    const top = c.top + (from / 60) * hourRef.current;
    return new DOMRect(c.left, top, c.width, Math.max(((to - from) / 60) * hourRef.current, 18));
  };

  const minuteAt = (clientY: number, step = SNAP) => {
    const top = grid.current!.getBoundingClientRect().top;
    return Math.min(Math.max(Math.floor((((clientY - top) / hourRef.current) * 60) / step) * step, 0), MINUTES_PER_DAY - MIN_BLOCK_MINUTES);
  };

  /** The line of the grid nearest to the pointer: the end of a range is drawn to a line, not into a cell. */
  const lineAt = (clientY: number, step = SNAP) => {
    const top = grid.current!.getBoundingClientRect().top;
    return Math.min(Math.max(Math.round((((clientY - top) / hourRef.current) * 60) / step) * step, 0), MINUTES_PER_DAY);
  };

  /** While something is held near the top or bottom edge, the grid scrolls on; [follow] redraws after every scroll. */
  const scrollAtEdges = (pointer: { current: PointerEvent | null }, from: { x?: number; y?: number }, follow: (e: PointerEvent) => void) => {
    const el = scroller.current!;
    let frame = 0;
    const step = () => {
      const e = pointer.current;
      const r = el.getBoundingClientRect();
      // A click near the edge, with the hand a little unsteady, scrolls nothing.
      const carried = e && Math.hypot(e.clientX - (from.x ?? e.clientX), e.clientY - (from.y ?? e.clientY)) > 10;
      if (e && carried && e.clientX >= r.left && e.clientX <= r.right) {
        const up = r.top + EDGE_PX - e.clientY, down = e.clientY - (r.bottom - EDGE_PX);
        // Above the grid is the all-day row: a task can be dropped there, so only the grid's own edge scrolls.
        if (up > 0 && up <= EDGE_PX) el.scrollTop -= Math.ceil(up / 4);
        else if (down > 0) el.scrollTop += Math.ceil(Math.min(down, EDGE_PX) / 4);
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    const scrolled = () => { if (pointer.current) follow(pointer.current); };
    el.addEventListener("scroll", scrolled);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", scrolled);
    };
  };

  /** Esc while something is held: nothing moves, and letting go afterwards is not a click. */
  const letGo = () => {
    markZone(null);
    setDrag(null);
    setDraw(null);
    dragging.current = true;
    window.addEventListener("pointerup", () => setTimeout(() => { dragging.current = false; }, 50), { once: true });
  };
  useEscape(letGo, drag != null || draw != null);
  const pointer = useRef<PointerEvent | null>(null);
  const dragNow = useRef(drag);
  dragNow.current = drag;
  const drawNow = useRef(draw);
  drawNow.current = draw;

  // While a block is held: follow the pointer, drop it on release. Only a real move is a drag; press and release is a click.
  const holding = drag != null;
  useEffect(() => {
    if (!holding) return;
    pointer.current = null;
    const colWidth = (grid.current?.querySelector(".daycol") as HTMLElement | null)?.offsetWidth ?? 100;
    const index = days.indexOf(dragNow.current!.entry.date);
    const at = (d: Drag, e: PointerEvent): Drag => {
      const step = stepOf(e);
      const dy = e.clientY - d.y + scroller.current!.scrollTop - d.scroll;
      const dMin = Math.round(((dy / hourRef.current) * 60) / step) * step;
      const dDay = d.mode === "move" ? Math.min(Math.max(Math.round((e.clientX - d.x) / colWidth), -index), days.length - 1 - index) : 0;
      return { ...d, dMin, dDay, moved: d.moved || Math.abs(dy) > 4 || Math.abs(e.clientX - d.x) > 4, copy: d.mode === "move" && copyKey(e) };
    };
    const move = (e: PointerEvent) => {
      const d = dragNow.current;
      if (!d) return;
      pointer.current = e;
      const next = at(d, e);
      if (next.moved) dragging.current = true;
      markZone(next.moved && d.mode === "move" && canUnplan(d.entry) ? panelAt(e.clientX, e.clientY) ?? allDayAt(e.clientX, e.clientY) : null);
      if (next.dMin !== d.dMin || next.dDay !== d.dDay || next.moved !== d.moved || next.copy !== d.copy) {
        dragNow.current = next;
        setDrag(next);
      }
    };
    const up = (e: PointerEvent) => {
      if (!dragNow.current) return;
      const drag = at(dragNow.current, e);
      const shift = drag.dDay * MINUTES_PER_DAY + drag.dMin;
      markZone(null);
      // Over the panel only a task is taken; an event dropped there stays where it was.
      const onPanel = drag.moved && drag.mode === "move" && !!panelAt(e.clientX, e.clientY);
      const onAllDay = drag.moved && drag.mode === "move" && canUnplan(drag.entry) && !copyKey(e) && !!allDayAt(e.clientX, e.clientY);
      if (onPanel) onUnplan(drag.entry.task.id);
      else if (onAllDay) onDropTask(drag.entry.task.id, days[index + drag.dDay], null, drag.entry.occurrence);
      else if (drag.moved && shift !== 0) {
        if (drag.mode === "move" && copyKey(e)) onCopy(drag.entry, shift);
        else onShift(drag.entry, drag.mode === "move" ? shift : 0, shift);
      }
      setDrag(null);
      // The click that ends a drag comes right after this; it must not open the block.
      if (dragging.current) setTimeout(() => { dragging.current = false; }, 50);
    };
    // The browser took the gesture over: nothing was dropped, so nothing moves.
    const cancel = () => {
      markZone(null);
      setDrag(null);
      setTimeout(() => { dragging.current = false; }, 50);
    };
    const noScroll = (e: TouchEvent) => e.preventDefault();
    const stopScrolling = scrollAtEdges(pointer, dragNow.current!, move);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", noScroll, { passive: false });
    return () => {
      stopScrolling();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", noScroll);
    };
  }, [holding]); // eslint-disable-line react-hooks/exhaustive-deps

  // Drawing a new event on an empty column, down or up from where it was begun.
  const drawing = draw != null;
  useEffect(() => {
    if (!drawing) return;
    pointer.current = null;
    const at = (d: Draw, e: PointerEvent): Draw => {
      const origin = d.origin ?? d.from;
      const to = lineAt(e.clientY, stepOf(e));
      return to < origin ? { ...d, from: to, to: Math.max(origin, to + MIN_BLOCK_MINUTES) } : { ...d, from: origin, to: Math.max(to, origin + MIN_BLOCK_MINUTES) };
    };
    const move = (e: PointerEvent) => {
      const d = drawNow.current;
      if (!d) return;
      pointer.current = e;
      const next = at(d, e);
      if (next.to !== d.to || next.from !== d.from) {
        drawNow.current = next;
        setDraw(next);
      }
    };
    const up = (e: PointerEvent) => {
      const d = drawNow.current;
      if (!d) return;
      const drawn = Math.abs(e.clientY - (d.y ?? e.clientY)) >= CLICK_PX;
      const { from, to } = drawn ? at(d, e) : { from: d.origin ?? d.from, to: undefined };
      onNew(d.day, from, to, rectOf(d.day, from, to ?? from + 60));
      setDraw(null);
    };
    const stopScrolling = scrollAtEdges(pointer, { y: drawNow.current!.y }, move);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      stopScrolling();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [drawing]); // eslint-disable-line react-hooks/exhaustive-deps

  // The header has no scrollbar: as much room is left there, so the days stand over their columns.
  const [bar, setBar] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setBar(el.offsetWidth - el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const hold = useRef<ReturnType<typeof setTimeout>>();
  const latest = useRef<BlockActions>(null as unknown as BlockActions);
  latest.current = {
    open: (e, at) => { if (!dragging.current) onOpen(e, at); },
    toggle: onToggle,
    menu: onMenu,
    /** Mouse: drag at once. Touch: hold still for a moment first, so a swipe still scrolls. */
    press: (e, entry, mode) => {
      // A press on a block is never a press on the empty column under it, even when the block can't be moved.
      e.stopPropagation();
      if (isVirtual(entry.task) || e.button !== 0) return;
      if ((e.target as HTMLElement).closest(".check")) return;
      const begin = () => {
        if (e.pointerType !== "mouse") {
          dragging.current = true;
          navigator.vibrate?.(20);
        }
        setDrag({ entry, mode, x: e.clientX, y: e.clientY, dMin: 0, dDay: 0, moved: e.pointerType !== "mouse", copy: mode === "move" && copyKey(e), scroll: scroller.current?.scrollTop ?? 0 });
      };
      if (e.pointerType === "mouse") return begin();
      clearTimeout(hold.current);
      const x = e.clientX, y = e.clientY;
      hold.current = setTimeout(begin, 400);
      const cancel = (ev: PointerEvent) => {
        if (ev.type === "pointermove" && Math.hypot(ev.clientX - x, ev.clientY - y) < 6) return;
        clearTimeout(hold.current);
        window.removeEventListener("pointermove", cancel);
        window.removeEventListener("pointerup", cancel);
      };
      window.addEventListener("pointermove", cancel);
      window.addEventListener("pointerup", cancel);
    },
    pressEmpty: (ev, day) => {
      lastPointer.current = ev.pointerType;
      if (ev.pointerType !== "mouse" || ev.button !== 0) return;
      const from = minuteAt(ev.clientY, stepOf(ev));
      setDraw({ day, from, to: from + MIN_BLOCK_MINUTES, y: ev.clientY, origin: from });
    },
    // Touch: a tap is a new event at that time (the mouse draws one instead).
    tapEmpty: (ev, day) => {
      if (lastPointer.current !== "mouse") {
        const from = minuteAt(ev.clientY);
        onNew(day, from, undefined, rectOf(day, from, from + 60));
      }
    },
    dragOver: (ev, day) => {
      if (!ev.dataTransfer.types.includes(TASK_DRAG)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "move";
      const from = minuteAt(ev.clientY, stepOf(ev));
      if (dropAt?.day !== day || dropAt.from !== from) setDropAt({ day, from, to: Math.min(from + 30, MINUTES_PER_DAY) });
    },
    drop: (ev, day) => {
      const id = ev.dataTransfer.getData(TASK_DRAG);
      if (!id) return;
      ev.preventDefault();
      setDropAt(null);
      onDropTask(id, day, minuteAt(ev.clientY, stepOf(ev)), ev.dataTransfer.getData(FROM_CALENDAR), ev.dataTransfer.getData(GRABBED));
    },
  };
  const actions = useMemo<BlockActions>(() => ({
    open: (e, at) => latest.current.open(e, at),
    toggle: (e) => latest.current.toggle(e),
    menu: (e, ev) => latest.current.menu(e, ev),
    press: (ev, e, mode) => latest.current.press(ev, e, mode),
    pressEmpty: (ev, day) => latest.current.pressEmpty(ev, day),
    tapEmpty: (ev, day) => latest.current.tapEmpty(ev, day),
    dragOver: (ev, day) => latest.current.dragOver(ev, day),
    drop: (ev, day) => latest.current.drop(ev, day),
  }), []);

  const allDay = days.map((d) => (entries.get(d) ?? EMPTY).filter((e) => e.start == null));
  const hasAllDay = allDay.some((l) => l.length);
  const hidden = allDay.reduce((n, l) => Math.max(n, l.length - ALL_DAY_ROWS), 0);
  const heldDay = drag?.moved ? days.indexOf(drag.entry.date) : -1;
  const dropIntoAllDay = (ev: React.DragEvent, day: LocalDate) => {
    const id = ev.dataTransfer.getData(TASK_DRAG);
    if (!id) return;
    ev.preventDefault();
    setDropAt(null);
    onDropTask(id, day, null, ev.dataTransfer.getData(FROM_CALENDAR), ev.dataTransfer.getData(GRABBED));
  };
  const overAllDay = (ev: React.DragEvent) => {
    if (!ev.dataTransfer.types.includes(TASK_DRAG)) return;
    ev.preventDefault();
    setDropAt(null);
  };
  return (
    <div className={`grid-wrap ${secondZone ? "two-zones" : ""}`} onDragLeave={(ev) => !ev.currentTarget.contains(ev.relatedTarget as Node) && setDropAt(null)}>
      <div className="grid-head" style={{ paddingRight: bar }}>
        <div className="gutter">
          {scaleInfo && days.length > 0 && (
            <>
              <b title="Номер недели">Н{isoWeek(days[Math.floor(days.length / 2)])}</b>
              {!secondZone && <span title={`Часовой пояс: ${zone()}`}>{zoneLabel(days[0])}</span>}
            </>
          )}
          {secondZone && days.length > 0 && (
            <span className="zones">
              <span title={`Второй пояс: ${zoneCity(secondZone)}`}>{zoneLabel(days[0], secondZone)}</span>
              <span title={`Часовой пояс: ${zone()}`}>{zoneLabel(days[0])}</span>
            </span>
          )}
        </div>
        {days.map((d) => (
          <div key={d} role="button" tabIndex={0} aria-label={`Открыть день: ${WEEKDAYS_SHORT[dayOfWeek(d) - 1]}, ${parts(d)[2]}`} className={`day ${d === today ? "today" : ""}`} onClick={() => onDay(d)}
            onKeyDown={(ev) => ev.key === "Enter" && onDay(d)}>
            <div className="w">{WEEKDAYS_SHORT[dayOfWeek(d) - 1]}</div>
            <div className="n">{parts(d)[2]}</div>
          </div>
        ))}
      </div>
      {(hasAllDay || carrying || (drag?.moved && canUnplan(drag.entry))) && (
        <div className={`allday-row ${allDayOpen ? "open" : ""}`} style={{ paddingRight: bar }}>
          <div className="gutter">
            весь день
            {hidden > 0 && <button className="more-link" onClick={() => setAllDayOpen(!allDayOpen)}>{allDayOpen ? "свернуть" : `+${hidden}`}</button>}
          </div>
          {days.map((d, i) => (
            <div key={d} className="col" onClick={(ev) => onNew(d, null, undefined, ev.currentTarget.getBoundingClientRect())} onDragOver={overAllDay} onDrop={(ev) => dropIntoAllDay(ev, d)}>
              {(allDayOpen ? allDay[i] : allDay[i].slice(0, ALL_DAY_ROWS)).map((e) => (
                <EntryChip key={`${e.task.id}:${e.occurrence}:${e.part}`} e={e} color={colorOf(e.task)} past={dimPast && entryEnd(e) < now}
                  onOpen={onOpen} onToggle={onToggle} onMenu={onMenu} />
              ))}
              {!allDayOpen && allDay[i].length > ALL_DAY_ROWS && (
                <button className="more-link" onClick={(ev) => { ev.stopPropagation(); setAllDayOpen(true); }}>ещё {allDay[i].length - ALL_DAY_ROWS}</button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="grid-scroll" ref={scroller}>
        <div className="grid" style={{ height: hourPx * 24 }} ref={grid}>
          <div className="hours">
            {Array.from({ length: 23 }, (_, h) => <span key={h} style={{ top: (h + 1) * hourPx }}>{String(h + 1).padStart(2, "0")}:00</span>)}
            {secondZone && days.length > 0 && Array.from({ length: 23 }, (_, h) => (
              <span key={`z${h}`} className="alt" style={{ top: (h + 1) * hourPx }}>{clockIn(days[0], (h + 1) * 60, secondZone)}</span>
            ))}
          </div>
          {days.map((d, di) => (
            <DayColumn key={d} day={d} isToday={d === today} list={entries.get(d) ?? EMPTY} colorOf={colorOf} dimPast={dimPast} now={now} hourPx={hourPx}
              workStart={work?.start ?? null} workEnd={work?.end ?? null}
              held={di === heldDay && !drag!.copy ? drag!.entry : null}
              ghost={drag?.moved && heldDay + drag.dDay === di ? drag : null}
              draw={draw?.day === d ? draw : dropAt?.day === d ? dropAt : null} actions={actions} />
          ))}
        </div>
      </div>
    </div>
  );
}
