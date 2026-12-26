import { DEVELOPER } from "./developer";

/** What a page is called in the tab, and what a search result or a link preview says about it. */
export interface Head {
  title: string;
  description: string;
}

/** The pages with an address of their own. Those of the docs and the examples have theirs in their own files. */
export const HEADS = {
  "/": {
    title: "Auxin: run the whole stack, follow every request",
    description:
      "Point Auxin at the folder that holds your repos. It finds the services, starts them in order, and shows where a request went and how long each step took.",
  },
  "/examples": {
    title: "Examples",
    description: "Six worked examples to copy, from easy to hard: every file, every command, and what Auxin shows at the end.",
  },
  "/mcp": {
    title: "MCP server (planned)",
    description:
      "Planned, not built yet: an MCP server that lets an AI assistant ask Auxin what your services are doing. And what a coding agent can do with Auxin today.",
  },
  "/developer": {
    title: DEVELOPER.name,
    description: `${DEVELOPER.name} makes Auxin, the desktop app that runs your local services. Where to find the developer, how Auxin is made, and how to take part.`,
  },
  "/download": {
    title: "Download",
    description: "Download Auxin for macOS, Windows or Linux, or build it from source: what you need, and what to do at the first launch.",
  },
} satisfies Record<string, Head>;

export const NOT_FOUND: Head = { title: "Page not found", description: "This address leads nowhere on this site." };

/** The title in the tab. The start page has its own. */
export const inTab = (title: string, site = "Auxin") => `${title} · ${site}`;
