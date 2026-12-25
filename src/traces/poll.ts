import { useEffect, useState } from "react";

/**
 * What `read` gives, read again every `ms` for as long as the component is on screen.
 * Pass a function that stays the same between renders.
 */
export function usePolled<T>(read: () => Promise<T>, ms = 2000): T | undefined {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    let gone = false;
    let timer: number | undefined;
    const again = async () => {
      try {
        const next = await read();
        if (!gone) setValue(next);
      } catch {
        // Keep showing what was read before.
      }
      if (!gone) timer = window.setTimeout(again, ms);
    };
    void again();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [read, ms]);
  return value;
}
