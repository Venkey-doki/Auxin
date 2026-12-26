// Lints the app's TypeScript and its start helpers. Formatting is Prettier's job, so its overlapping rules are off.
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    "dist",
    "coverage",
    "src-tauri/target",
    "src-tauri/gen",
    "fixtures",
    "website/dist",
    "website/public",
    // Copied in by the shadcn command from shadcn/ui and React Bits: kept as they come, so that they can be compared with the originals.
    "website/src/components/ui",
    "website/src/components/bits",
  ]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    rules: {
      // `_name` marks a value left unused on purpose; `{ dropped: _, ...rest }` omits a key.
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
  {
    // Loaded into users' own services, whatever their Node: newer syntax would stop them from starting.
    files: ["src-tauri/helpers/**/*.cjs"],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 2017, sourceType: "commonjs", globals: globals.node },
    rules: { "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }] },
  },
  prettier,
]);
