import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type LocalDate, formatTime, parseTime } from "../core/date";
import { argbOf, cssColor } from "../data/model";
import { PALETTE, PRIORITY_COLORS } from "./format";
import { Icon } from "./icons";

/** What Escape closes now, the latest opened last. */
const escapes: (() => void)[] = [];
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !escapes.length) return;
    e.preventDefault();
    escapes[escapes.length - 1]();
  });
}

const openedListeners = new Set<() => void>();
/** How many things Escape (or a phone's "Back") would close, one after another. */
export const openedCount = (): number => escapes.length;
export const closeTop = (): void => escapes[escapes.length - 1]?.();
/** Calls [l] whenever something opens or closes. */
export function onOpened(l: () => void): () => void {
  openedListeners.add(l);
  return () => { openedListeners.delete(l); };
}

/** Escape calls [onEscape] while [active], unless something opened later takes it first. */
export function useEscape(onEscape: () => void, active = true): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const run = () => latest.current();
    escapes.push(run);
    openedListeners.forEach((l) => l());
    return () => {
      const i = escapes.lastIndexOf(run);
      if (i >= 0) escapes.splice(i, 1);
      openedListeners.forEach((l) => l());
    };
  }, [active]);
}

/** Gives the keyboard back to what had it once this window closes. */
export function useFocusBack(): void {
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => { if (before?.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true }); };
  }, []);
}

/**
 * A field typed into piece by piece: what is typed is taken when it's finished (Enter, leaving the
 * field or a pause), so "1" of "12:30" is not 01:00; a choice from the browser's picker at once.
 * An unfinished or emptied field changes nothing and shows the old value again.
 */
function useTyped<T>(value: T, format: (v: T) => string, parse: (s: string) => T | null, commit: (v: T) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const typing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const latest = useRef({ draft, value, commit });
  latest.current = { ...latest.current, value, commit };
  const finish = (left: boolean) => {
    clearTimeout(timer.current);
    const { draft: d, value: v, commit: save } = latest.current;
    if (d == null) return;
    const parsed = parse(d);
    if (parsed == null && !left) return;
    latest.current.draft = null;
    setDraft(null);
    if (parsed != null && format(parsed) !== format(v)) save(parsed);
  };
  const end = useRef(finish);
  end.current = finish;
  useEffect(() => () => end.current(true), []);
  return {
    value: draft ?? format(value),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter") { typing.current = false; finish(true); }
      else if (e.key !== "Tab") typing.current = true;
    },
    onPointerDown: () => { typing.current = false; },
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      latest.current.draft = e.target.value;
      setDraft(e.target.value);
      clearTimeout(timer.current);
      if (!typing.current) finish(false);
      else timer.current = setTimeout(() => finish(false), 1_500);
    },
    onBlur: () => { typing.current = false; finish(true); },
  };
}

type FieldProps = { label: string; style?: React.CSSProperties };

/** A date; years before 1900 are a year still being typed. */
export function DateField({ value, onChange, label, style }: FieldProps & { value: LocalDate | null; onChange: (d: LocalDate) => void }) {
  const field = useTyped<LocalDate>(value ?? "", (v) => v, (t) => (/^\d{4}-\d{2}-\d{2}$/.test(t) && t >= "1900" && t < "2200" ? t : null), onChange);
  return <input className="field" type="date" style={style} aria-label={label} {...field} />;
}

/** A time of day in minutes. */
export function TimeField({ value, onChange, label, style }: FieldProps & { value: number | null; onChange: (t: number) => void }) {
  const field = useTyped<number>(value ?? -1, (v) => (v < 0 ? "" : formatTime(v)), parseTime, onChange);
  return <input className="field" type="time" style={style} aria-label={label} {...field} />;
}

/** A whole number that can be cleared and typed anew; [min]..[max]. */
export function NumberField({ value, onChange, min, max, label, style }: FieldProps & { value: number; onChange: (n: number) => void; min: number; max: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const fit = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  return (
    <input className="field" type="number" min={min} max={max} style={style} aria-label={label} value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== "" && Number.isFinite(n)) onChange(fit(n));
      }}
      onBlur={() => setDraft(null)} />
  );
}

/** One line of text that shows whole, however long: it wraps and grows. Enter finishes it. */
export function TitleField({ value, onChange, onBlur, onEnter, autoFocus, label = "Название" }: {
  value: string; onChange: (v: string) => void; onBlur?: () => void; onEnter?: () => void; autoFocus?: boolean; label?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let width = el.offsetWidth;
    const seen = new ResizeObserver(() => {
      if (el.offsetWidth !== width) { width = el.offsetWidth; fit(); }
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [value]);
  return (
    <textarea ref={ref} className="plain detail-title" rows={1} value={value} placeholder="Название" aria-label={label} autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, " "))} onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (onEnter) onEnter();
        else e.currentTarget.blur();
      }} />
  );
}

export function Dialog({ title, children, actions, onClose }: { title: string; children: ReactNode; actions?: ReactNode; onClose: () => void }) {
  useEscape(onClose);
  useFocusBack();
  // Drawn over the page: inside a menu its buttons would take the look of the menu's.
  return createPortal(
    <div className="dialog-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>, document.body);
}

/** The round-cornered box of a task, coloured by priority like the app's PriorityCheckbox. */
export function Check({ done, wont, priority, onToggle, label }: { done: boolean; wont?: boolean; priority: number; onToggle: () => void; label?: string }) {
  const color = PRIORITY_COLORS[priority];
  return (
    <button
      className={`check ${done ? "on" : ""}`}
      style={!done && color ? { borderColor: color } : undefined}
      aria-label={label ?? (done ? "Вернуть в работу" : "Выполнить")}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      // Enter ticks the box; the row around it would open the task as well.
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}
    >
      {done && <Icon name={wont ? "close" : "done"} size={14} />}
    </button>
  );
}

/** Colour choice: none (the list's colour) or one of the app's palette. */
export function Swatches({ value, onChange, allowNone = true, palette = PALETTE }: {
  value: number | null; onChange: (c: number | null) => void; allowNone?: boolean; palette?: string[];
}) {
  const current = cssColor(value);
  return (
    <div className="swatches">
      {allowNone && <button className={`swatch none ${value == null ? "on" : ""}`} title="Без цвета" aria-label="Без цвета" onClick={() => onChange(null)} />}
      {palette.map((c) => (
        <button key={c} className={`swatch ${current === c ? "on" : ""}`} style={{ background: c }} aria-label={`Цвет ${c}`} onClick={() => onChange(argbOf(c))} />
      ))}
    </div>
  );
}

export interface MenuItem {
  /** A line above this item: the start of another group. */
  group?: boolean;
  label: string;
  icon?: string;
  danger?: boolean;
  onClick: () => void;
}

/**
 * A button that opens a small menu under it. The menu is drawn over the page, not inside what
 * scrolls around the button, so no edge cuts it off.
 */
export function MenuButton({ icon = "more", iconColor, label, items, up, children }: {
  icon?: string; iconColor?: string; label: string; items: MenuItem[];
  /** Opens above the button (at the bottom of a card). */
  up?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = (back = false) => {
    setOpen(false);
    if (back) button.current?.focus({ preventScroll: true });
  };
  useEscape(() => close(true), open);
  // Under the button (or above it), its right edge at the button's, always inside the screen.
  useLayoutEffect(() => {
    const el = list.current, at = button.current?.getBoundingClientRect();
    if (!open || !el || !at) return;
    const w = el.offsetWidth, h = el.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const top = up || (at.bottom + h > vh - 8 && at.top - h >= 8) ? at.top - h : at.bottom;
    el.style.left = `${Math.max(8, Math.min(at.right - w, vw - w - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(top, vh - h - 8))}px`;
    el.style.visibility = "visible";
    el.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const elsewhere = (e: Event) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("mousedown", elsewhere, true);
    window.addEventListener("scroll", elsewhere, true);
    window.addEventListener("resize", elsewhere);
    return () => {
      window.removeEventListener("mousedown", elsewhere, true);
      window.removeEventListener("scroll", elsewhere, true);
      window.removeEventListener("resize", elsewhere);
    };
  }, [open]);
  const move = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") {
      if (e.key === "Escape") { e.preventDefault(); close(true); }
      return;
    }
    e.preventDefault();
    const all = [...list.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];
    all[(all.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  };
  const toggle = (e: React.MouseEvent) => { e.stopPropagation(); setOpen(!open); };
  return (
    <div style={{ position: "relative", display: "inline-block" }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}>
      {children ? (
        <button ref={button} className="btn ghost" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>{children}</button>
      ) : (
        <button ref={button} className="icon-btn" title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
          <Icon name={icon} color={iconColor} />
        </button>
      )}
      {open && createPortal(
        <div ref={list} className="menu over" role="menu" aria-label={label} style={{ position: "fixed", visibility: "hidden" }}
          onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onKeyDown={move}>
          {items.map((it) => (
            <button key={it.label} role="menuitem" className={`${it.danger ? "error-text" : ""} ${it.group ? "menu-group" : ""}`} onClick={() => { close(true); it.onClick(); }}>
              {it.icon && <Icon name={it.icon} size={18} />}
              {it.label}
            </button>
          ))}
        </div>, document.body)}
    </div>
  );
}

/** Which repeats a change is for: asked inside a card, before it is done. */
export function ScopeAsk<K extends string>({ title, options, danger, onPick, onCancel }: {
  title: string; options: { key: K; label: string }[]; danger?: K; onPick: (k: K) => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onCancel);
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest" }); }, []);
  return (
    <div ref={ref} className="menu" style={{ position: "static" }} role="menu" aria-label={title}>
      <div className="muted small" style={{ padding: "6px 12px" }}>{title}</div>
      {options.map((o) => <button key={o.key} role="menuitem" className={o.key === danger ? "error-text" : undefined} onClick={() => onPick(o.key)}>{o.label}</button>)}
      <button onClick={onCancel}>Отмена</button>
    </div>
  );
}

/** Asks for a name (new list, rename). */
export function NameDialog({ title, initial = "", withColor, initialColor = null, onSave, onClose }: {
  title: string; initial?: string; withColor?: boolean; initialColor?: number | null;
  onSave: (name: string, color: number | null) => void; onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [color, setColor] = useState<number | null>(initialColor);
  const save = () => {
    if (!name.trim()) return;
    onSave(name.trim(), color);
    onClose();
  };
  return (
    <Dialog title={title} onClose={onClose} actions={<>
      <button className="btn" onClick={onClose}>Отмена</button>
      <button className="btn primary" onClick={save} disabled={!name.trim()}>Сохранить</button>
    </>}>
      <div className="form">
        <input className="field" autoFocus value={name} placeholder="Название" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
        {withColor && <Swatches value={color} onChange={setColor} />}
      </div>
    </Dialog>
  );
}

export function Empty({ emoji, text }: { emoji: string; text: string }) {
  return <div className="empty"><div className="big">{emoji}</div>{text}</div>;
}
