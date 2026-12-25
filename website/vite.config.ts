import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // "@/" stands for src/, as tsconfig.json says.
  resolve: { tsconfigPaths: true },
  server: {
    port: 1430,
    strictPort: true,
    // The design tokens live in the app (../src/theme.css), shared by both.
    fs: { allow: [".."] },
  },
});
