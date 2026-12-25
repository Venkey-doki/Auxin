import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

/** What the frame understands and what it reports: src/dev/demoEmbed.ts in the app's folder. */
type Action = "start" | "stop" | "follow" | "logs";
export type DemoState = "stopped" | "starting" | "running";

/** The real app in its frame (/demo): how its sample services are doing, whether it shows a followed request, and how to tell it what to do. */
export function useDemo(reduce: boolean) {
  const frame = useRef<HTMLIFrameElement>(null);
  /** What is watched: the stack starts by itself when this comes into view. */
  const view = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<DemoState>("stopped");
  const [following, setFollowing] = useState(false);
  /** It is loaded once the reader comes near it. */
  const [open, setOpen] = useState(false);
  /** It has answered once. What was asked for before that is told as soon as it does. */
  const ready = useRef(false);
  const wanted = useRef<Action>(null);
  const started = useRef(false);

  const tell = useCallback(
    (action: Action) => {
      started.current = true;
      setOpen(true);
      if (!ready.current) wanted.current = action;
      frame.current?.contentWindow?.postMessage({ type: "auxin-demo", action }, location.origin);
      // The steps come in at the bottom of the window.
      if (action === "follow") view.current!.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    },
    [reduce],
  );

  const heard = useEffectEvent((e: MessageEvent) => {
    if (e.origin !== location.origin || e.source !== frame.current?.contentWindow || e.data?.type !== "auxin-demo") return;
    setState(e.data.state);
    setFollowing(e.data.following);
    ready.current = true;
    if (wanted.current) tell(wanted.current);
    wanted.current = null;
  });
  useEffect(() => {
    const message = (e: MessageEvent) => heard(e);
    addEventListener("message", message);
    return () => removeEventListener("message", message);
  }, []);

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setOpen(true), { rootMargin: "30%" });
    io.observe(view.current!);
    return () => io.disconnect();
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

  return { frame, view, open, state, following, tell };
}
export type Demo = ReturnType<typeof useDemo>;
