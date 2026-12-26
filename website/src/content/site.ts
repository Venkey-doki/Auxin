/**
 * The page about the planned MCP server (pages/Mcp.tsx) is hidden for now. With true it is back at /mcp, and so are
 * its place in the menu and the footer and what the docs and an example say about it.
 */
export const SHOW_MCP: boolean = false;

/** What the site says in more than one place. */
export const NAV: { label: string; to: string; planned?: boolean }[] = [
  { label: "Docs", to: "/docs" },
  { label: "Examples", to: "/examples" },
  ...(SHOW_MCP ? [{ label: "MCP", to: "/mcp", planned: true }] : []),
  { label: "Developer", to: "/developer" },
  { label: "Download", to: "/download" },
];

export const NOTE = "Free. Runs on your machine. Built for macOS, Windows and Linux.";
/** The start page's first button. There is no release yet: once there is one, change it by hand. */
export const BUILD = "Build from source";
