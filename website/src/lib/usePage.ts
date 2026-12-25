import { useEffect } from "react";

/** The page's name in the tab and what a search result says about it. */
export function usePage(title: string, description: string) {
  useEffect(() => {
    document.title = title;
    const set = (selector: string, value: string) => document.head.querySelector(selector)?.setAttribute("content", value);
    set('meta[name="description"]', description);
    set('meta[property="og:title"]', title);
    set('meta[property="og:description"]', description);
  }, [title, description]);
}
