import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, runnerImport, type Plugin } from "vite";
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

// "@/" stands for src/, as tsconfig.json says.
const resolve = { tsconfigPaths: true };

/** Link previews and some search engines don't run the page's script: every address gets an index.html that names its page. */
function headOfEachPage(): Plugin {
  const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return {
    name: "head-of-each-page",
    apply: "build",
    enforce: "post",
    async generateBundle(_, bundle) {
      const page = bundle["index.html"];
      if (page?.type !== "asset") return this.error("There is no index.html to write the pages from.");
      const html = String(page.source);
      const { module } = await runnerImport<typeof import("./src/content/site-map")>("/src/content/site-map.ts", { resolve, logLevel: "error" });
      for (const [path, { title, description }] of module.SITE_MAP) {
        const source = html
          .replace(/<title>.*?<\/title>/, () => `<title>${escape(title)}</title>`)
          .replace(
            /(<meta (?:name|property)="(?:og:)?(title|description)" content=")[^"]*/g,
            (_all, tag: string, which: string) => tag + escape(which === "title" ? title : description),
          );
        if (path === "/") page.source = source;
        else this.emitFile({ type: "asset", fileName: path.slice(1) + (path.endsWith(".html") ? "" : "/index.html"), source });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), leaveOutTodos(), headOfEachPage()],
  resolve,
  server: {
    port: 1430,
    strictPort: true,
    // The design tokens live in the app (../src/theme.css), shared by both.
    fs: { allow: [".."] },
  },
});
