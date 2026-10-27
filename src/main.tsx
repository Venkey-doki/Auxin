import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

async function start() {
  // Plain-browser preview (`npm run dev` without Tauri) and the website's demo build
  // (`npm run build:demo`): fake the backend. Release builds never include it.
  if ((import.meta.env.DEV || import.meta.env.MODE === "demo") && !("__TAURI_INTERNALS__" in window)) {
    const { installMockBackend } = await import("./dev/mockBackend");
    installMockBackend();
    const { installDemoEmbed } = await import("./dev/demoEmbed");
    installDemoEmbed();
  }
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
