// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { installCli: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { api } from "../lib/api";
import { useStore } from "../state/store";
import { CommandPalette } from "./CommandPalette";
import readme from "../../README.md?raw";
import features from "../../website/src/lib/features.ts?raw";
import docs from "../../website/src/content/docs/auxin-command.tsx?raw";

it("installs the command line tool, on every system and without a folder open", () => {
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<CommandPalette />));
  act(() => useStore.setState({ paletteOpen: true }));
  const [install, ...others] = document.querySelectorAll<HTMLElement>('[role="option"]');
  expect(others).toEqual([]);
  expect(install.textContent).toBe("Install command line toolUse auxin in a terminal");
  expect(api.installCli).not.toHaveBeenCalled();

  act(() => install.click());
  expect(api.installCli).toHaveBeenCalledTimes(1);
  expect(useStore.getState().paletteOpen).toBe(false);
  act(() => root.unmount());
});

it.each([
  ["README", readme],
  ["features list", features],
  ["docs page", docs],
])("is where the %s says to install it from, also for keyboards without ⌘", (_, text) => {
  // The lines around the label: all of them say how to get there.
  const at = text.indexOf("Install command line tool");
  const around = text.slice(Math.max(0, at - 300), at + 300);
  expect(around).toContain("⌘K");
  expect(around).toContain("Ctrl+K");
});
