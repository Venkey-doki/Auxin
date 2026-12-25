import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { DEVELOPER } from "./src/content/developer";
import { withoutTodos } from "./src/lib/todo";

/** A published page has no placeholders: what is still missing in src/content/developer.ts is left out, and named once in the terminal. */
function leaveOutTodos(): Plugin {
  const { data, missing } = withoutTodos(DEVELOPER);
  return {
    name: "leave-out-todos",
    apply: "build",
    load: (id) => (id.endsWith("/src/content/developer.ts") ? `export const DEVELOPER = ${JSON.stringify(data)};` : undefined),
    closeBundle() {
      if (missing.length) console.log(`Developer page: left out, because src/content/developer.ts still has a todo for them: ${missing.join(", ")}.`);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), leaveOutTodos()],
  // "@/" stands for src/, as tsconfig.json says.
  resolve: { tsconfigPaths: true },
  server: {
    port: 1430,
    strictPort: true,
    // The design tokens live in the app (../src/theme.css), shared by both.
    fs: { allow: [".."] },
  },
});
