import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { Failed } from "./components/Failed";
import { MovedFeatures, MovedGuide } from "./components/Moved";
import { Shell } from "./components/Shell";
import { SHOW_MCP } from "./content/site";
import "./index.css";

const router = createBrowserRouter([
  {
    Component: Shell,
    ErrorBoundary: Failed,
    // Nothing is shown until the first page's code is here: it is one short request.
    HydrateFallback: () => null,
    children: [
      { index: true, lazy: async () => ({ Component: (await import("./pages/Landing")).Landing }) },
      { path: "docs/:slug?", lazy: async () => ({ Component: (await import("./pages/Docs")).Docs }) },
      { path: "examples", lazy: async () => ({ Component: (await import("./pages/Examples")).Examples }) },
      { path: "examples/:slug", lazy: async () => ({ Component: (await import("./pages/Example")).Example }) },
      ...(SHOW_MCP ? [{ path: "mcp", lazy: async () => ({ Component: (await import("./pages/Mcp")).Mcp }) }] : []),
      { path: "developer", lazy: async () => ({ Component: (await import("./pages/Developer")).Developer }) },
      { path: "download", lazy: async () => ({ Component: (await import("./pages/Download")).Download }) },
      { path: "guide", Component: MovedGuide },
      { path: "features/:slug?", Component: MovedFeatures },
      { path: "*", lazy: async () => ({ Component: (await import("./pages/NotFound")).NotFound }) },
    ],
  },
]);

const show = () =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );

// The land follows the text, so the text is set in its own letters from the first moment. index.html has asked for them already.
const letters = ['660 1em "Archivo Variable"', 'italic 480 1em "Archivo Variable"', '1em "JetBrains Mono"'].map((font) => document.fonts.load(font, "A"));
void Promise.race([Promise.allSettled(letters), new Promise((late) => setTimeout(late, 1500))]).then(show);
