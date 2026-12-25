/** What the site says in more than one place. */
export const NAV: { label: string; to: string; soon?: boolean }[] = [
  { label: "Docs", to: "/docs" },
  { label: "Examples", to: "/examples" },
  { label: "MCP", to: "/mcp", soon: true },
  { label: "Developer", to: "/developer" },
  { label: "Download", to: "/download" },
];

export const NOTE = "Free. Runs on your machine, on macOS, Windows and Linux.";
/** There is no release yet, so the first action is to build it. */
export const BUILD = "Build from source";
