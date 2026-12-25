import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

/** The real app in its frame (/demo): whether its sample services run, and how to start and stop them. */
export function useDemo(reduce: boolean) {
  const frame = useRef<HTMLIFrameElement>(null);
  /** What is watched: the stack starts by itself when this comes into view. */
  const view = useRef<HTMLDivElement>(null);
  const [running, setRunning] = useState(0);
  /** The app brings its first lane into view when it opens, which would pull the page down to it. Until then it waits out of sight, inside the window. */
  const [settled, setSettled] = useState(false);
  /** It has answered once. A start that was asked for before that is told as soon as it does. */
  const ready = useRef(false);
  const wanted = useRef(false);
  const started = useRef(false);

  const tell = useCallback((action: "start" | "stop") => {
    started.current = true;
    if (!ready.current) wanted.current = action === "start";
    frame.current?.contentWindow?.postMessage({ type: "auxin-demo", action }, location.origin);
  }, []);

  const heard = useEffectEvent((e: MessageEvent) => {
    if (e.origin !== location.origin || e.source !== frame.current?.contentWindow || e.data?.type !== "auxin-demo") return false;
    setRunning(e.data.running ?? 0);
    ready.current = true;
    if (wanted.current) {
      wanted.current = false;
      tell("start");
    }
    return true;
  });
  useEffect(() => {
    let settling = 0;
    // The app also takes the focus when it opens. The keyboard belongs to the page, from its first link on.
    const giveBack = () => {
      if (document.activeElement !== frame.current) return;
      const { body } = document;
      body.tabIndex = -1;
      body.focus({ preventScroll: true });
      body.removeAttribute("tabindex");
    };
    const message = (e: MessageEvent) => {
      if (!heard(e) || settling) return;
      giveBack();
      settling = window.setTimeout(() => {
        giveBack();
        setSettled(true);
      }, 900);
    };
    addEventListener("message", message);
    return () => {
      clearTimeout(settling);
      removeEventListener("message", message);
    };
  }, []);

  // An empty log shows nothing: the stack starts by itself, once.
  useEffect(() => {
    if (reduce) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        if (!started.current) tell("start");
      },
      { threshold: 0.4 },
    );
    io.observe(view.current!);
    return () => io.disconnect();
  }, [reduce, tell]);

  return { frame, view, settled, running: running > 0, tell };
}
export type Demo = ReturnType<typeof useDemo>;
