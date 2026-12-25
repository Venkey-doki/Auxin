/** What the site says in more than one place. */
export const NAV: { label: string; to: string; planned?: boolean }[] = [
  { label: "Docs", to: "/docs" },
  { label: "Examples", to: "/examples" },
  { label: "MCP", to: "/mcp", planned: true },
  { label: "Developer", to: "/developer" },
  { label: "Download", to: "/download" },
];

export const NOTE = "Free. Runs on your machine. Built for macOS, Windows and Linux.";
/** The start page's first button. There is no release yet: once there is one, change it by hand. */
export const BUILD = "Build from source";
