import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Keeps what the reader is on where it is on screen while rows come in or grow above it: what's
 * under the pointer, else what has the focus, else an opened row. WebKit has no scroll anchoring
 * of its own, and Chromium's picks another element.
 *
 * `box` scrolls, and has one child with everything in it. A sticky header in there stays in place by
 * itself, and what it would cover as it gets higher moves down with it. `heldRef` has what is kept in
 * place; it has to stay in the page for that. `onSettled` hears after each change how far down the
 * rows above pushed.
 */
export function useSteady(box: HTMLElement | null, heldRef: RefObject<Element | null>, onSettled: (pushed: number) => void) {
  const settled = useRef(onSettled);
  useLayoutEffect(() => {
    settled.current = onSettled;
  });

  useEffect(() => {
    const content = box?.firstElementChild as HTMLElement | null | undefined;
    if (!box || !content) return;
    const header = content.querySelector("header");
    // A pointer that only rests here while rows come in isn't on any of them, so it counts once it moves or scrolls.
    let pointer: { x: number; y: number } | null = null;
    let place = 0;
    let headerHeight = 0;
    /** Whether a header that gets higher may not cover it. */
    let isInView = false;
    /** Where it is in the box on screen, wherever the page has the box. */
    const topOf = (el: Element) => el.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientTop;
    /** Its place in the content, which scrolling doesn't change. */
    const placeOf = (el: Element) => topOf(el) + box.scrollTop;
    const isRow = (el: Element | null | undefined) => !!el && content.contains(el) && el !== content && !el.closest("header");
    /** What's further down doesn't count: keeping that in place would move what's in view. */
    const isBelow = (el: Element) => el.getBoundingClientRect().top >= box.getBoundingClientRect().bottom;
    const hold = () => {
      const at = pointer && document.elementFromPoint(pointer.x, pointer.y);
      // An icon or a text may be replaced; the row it's in stays.
      const under = at?.closest('button, [role="listitem"]') ?? at;
      const held = [under, document.activeElement, content.querySelector('[aria-expanded="true"]')].find((el) => isRow(el) && !isBelow(el!));
      heldRef.current = held ?? null;
      headerHeight = header?.getBoundingClientRect().height ?? 0;
      if (!held) return;
      place = placeOf(held);
      const top = topOf(held);
      // A row's button counts as long as some of it shows. Anything else can be long, and with its top
      // out of view it's being read further down.
      const shows = top >= headerHeight || (held.matches("button") && top + held.getBoundingClientRect().height > headerHeight);
      // The header only stays on top of what it's the header of.
      isInView = shows && !!header?.parentElement?.contains(held);
    };
    /** How much more of it the header would cover than before, if it stayed where it was. */
    const newlyCovered = (el: Element, pushed: number) => {
      const height = header?.getBoundingClientRect().height ?? 0;
      return isInView ? Math.max(0, Math.min(height - headerHeight, height - (topOf(el) - pushed))) : 0;
    };
    const settle = () => {
      const held = heldRef.current;
      let pushed = held?.isConnected ? placeOf(held) - place : 0;
      if (held && pushed) pushed -= newlyCovered(held, pushed);
      if (pushed) {
        const top = box.scrollTop + pushed;
        // A short journey has no room to scroll, so make some.
        content.style.minHeight = "";
        if (top > box.scrollHeight - box.clientHeight) content.style.minHeight = `${top + box.clientHeight}px`;
        box.scrollTop = top;
      }
      hold();
      changes.takeRecords();
      settled.current(pushed);
    };
    const move = (e: MouseEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      hold();
    };
    const leave = () => {
      pointer = null;
      hold();
      if (!heldRef.current) content.style.minHeight = "";
    };

    // Runs after React's changes and before they're painted. A text counts too: a longer one can wrap.
    const changes = new MutationObserver(settle);
    box.style.setProperty("overflow-anchor", "none");
    changes.observe(content, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["style"] });
    box.addEventListener("pointermove", move);
    box.addEventListener("wheel", move, { passive: true });
    box.addEventListener("pointerleave", leave);
    box.addEventListener("focusin", hold);
    box.addEventListener("scroll", hold);
    return () => {
      changes.disconnect();
      heldRef.current = null;
      box.style.removeProperty("overflow-anchor");
      content.style.minHeight = "";
      box.removeEventListener("pointermove", move);
      box.removeEventListener("wheel", move);
      box.removeEventListener("pointerleave", leave);
      box.removeEventListener("focusin", hold);
      box.removeEventListener("scroll", hold);
    };
  }, [box, heldRef]);
}
