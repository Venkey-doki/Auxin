// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Stands in for the Rust side: a line is written once the service reads it, or never if the service ends first. */
const rust = vi.hoisted(() => ({ sent: [] as { text: string; written: () => void; failed: (why: string) => void }[] }));

vi.mock("../lib/api", () => ({
  api: {
    sendInput: vi.fn((_id: string, text: string) => new Promise<void>((written, failed) => rust.sent.push({ text, written, failed }))),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { useStore } from "../state/store";
import { LogView } from "./LogView";

let root: Root;
let host: HTMLElement;

const field = () => host.querySelector<HTMLInputElement>('[aria-label="Send input to process"]')!;
const type = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const send = () => act(async () => field().form!.requestSubmit());
const settle = (line: number, how: "written" | "failed") => act(async () => rust.sent[line][how]("input is closed"));
const sent = () => rust.sent.map((line) => line.text);
const toasts = () => useStore.getState().toasts.map(({ title, detail }) => [title, detail]);

beforeEach(() => {
  rust.sent = [];
  useStore.setState({ runtime: { "/w/db": { status: "running" } }, toasts: [] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<LogView ids={["/w/db"]} inputFor="/w/db" />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the input line, while the service isn't reading", () => {
  it("is empty at once, so a line isn't sent again, and keeps what is typed meanwhile", async () => {
    type("first");
    await send();
    expect([sent(), field().value]).toEqual([["first"], ""]);

    type("second");
    await settle(0, "written");
    expect(field().value).toBe("second");
    await send();
    expect([sent(), field().value]).toEqual([["first", "second"], ""]);
    expect(toasts()).toEqual([]);
  });

  it("gets the text back if it couldn't be sent, with the reason", async () => {
    type("first");
    await send();
    await settle(0, "failed");
    expect(field().value).toBe("first");
    expect(toasts()).toEqual([["Couldn't send input", "input is closed"]]);
  });

  it("doesn't put it over what was typed since", async () => {
    type("first");
    await send();
    type("second");
    await settle(0, "failed");
    expect(field().value).toBe("second");
    expect(toasts()).toEqual([["Couldn't send input", "input is closed"]]);
  });
});
