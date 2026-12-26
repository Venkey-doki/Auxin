/** Every address of the site with the head of its page, for the build (vite.config.ts). Vercel answers any other address with 404.html. */
import { docPath, PAGES } from "./docs";
import { examplePath, EXAMPLES } from "./examples";
import { HEADS, inTab, NOT_FOUND, type Head } from "./heads";
import { SHOW_MCP } from "./site";

export const SITE_MAP: [path: string, head: Head][] = [
  ...Object.entries(HEADS)
    .filter(([path]) => SHOW_MCP || path !== "/mcp")
    .map(([path, h]): [string, Head] => [path, path === "/" ? h : { ...h, title: inTab(h.title) }]),
  ...PAGES.map((p): [string, Head] => [docPath(p), { title: inTab(p.title, "Auxin docs"), description: p.lede }]),
  ...EXAMPLES.map((e): [string, Head] => [examplePath(e), { title: inTab(e.title), description: e.sentence }]),
  ["/404.html", { ...NOT_FOUND, title: inTab(NOT_FOUND.title) }],
];
