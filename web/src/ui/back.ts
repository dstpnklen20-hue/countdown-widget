import { useCallback, useEffect, useRef } from "react";
import { closeTop, onOpened, openedCount } from "./common";

/** Phones: "Back" closes what is open. With a mouse it only goes through the sections (Esc closes). */
const touch = () => window.matchMedia("(pointer: coarse)").matches;
const depthNow = () => (history.state as { tiktak?: number } | null)?.tiktak ?? 0;

/**
 * The browser's (and the phone's) "Back" within the site: it closes the card or the window on top,
 * then returns to the section before, and only then leaves. The page keeps as many steps in the
 * browser's history as there are things to go back from.
 */
export function useBack<S>(section: S, show: (s: S) => void): { left: (from: S) => void; back: (otherwise: S) => void } {
  const trail = useRef<S[]>([]);
  const latest = useRef({ section, show });
  latest.current = { section, show };
  const settle = useRef<() => void>(() => undefined);

  useEffect(() => {
    let ignore = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // After the screen has settled: a window that closed and a section that opened make one step, not two.
    const run = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const want = trail.current.length + (touch() ? openedCount() : 0);
        const have = depthNow();
        for (let i = have + 1; i <= want; i++) history.pushState({ tiktak: i }, "");
        if (want < have) {
          ignore = true;
          history.go(want - have);
        }
      }, 60);
    };
    settle.current = run;
    const pop = () => {
      if (ignore) {
        ignore = false;
        return;
      }
      const opened = touch() ? openedCount() : 0;
      if (depthNow() < trail.current.length + opened) {
        if (opened) closeTop();
        else {
          const before = trail.current.pop();
          if (before !== undefined) latest.current.show(before);
        }
      }
      run();
    };
    window.addEventListener("popstate", pop);
    const off = onOpened(run);
    run();
    return () => {
      clearTimeout(timer);
      window.removeEventListener("popstate", pop);
      off();
    };
  }, []);

  /** The section [from] was left for another one: "Back" returns to it. */
  const left = useCallback((from: S) => {
    if (trail.current[trail.current.length - 1] !== from) trail.current.push(from);
    if (trail.current.length > 20) trail.current.shift();
    settle.current();
  }, []);
  /** The arrow in a screen's header: the same as "Back", or [otherwise] when nothing was before it. */
  const back = useCallback((otherwise: S) => {
    latest.current.show(trail.current.pop() ?? otherwise);
    settle.current();
  }, []);
  return { left, back };
}
