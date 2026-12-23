// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({ api: { installCli: vi.fn(async () => undefined) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { api } from "../lib/api";
import { useStore } from "../state/store";
import { CommandPalette } from "./CommandPalette";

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
