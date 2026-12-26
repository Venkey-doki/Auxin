import { Commands } from "@/components/Commands";
import { A, Code } from "@/components/doc";
import { OS_NAME, SOURCE_COMMANDS, type OS } from "@/lib/release";
import { SYSTEMS } from "./systems";

/** Building Auxin on one system: what it needs, the commands, and where the app is afterwards. */
export function Source({ os, heading: H = "h2" }: { os: OS; heading?: "h2" | "h3" }) {
  const { needs, install, built } = SYSTEMS[os];
  return (
    <div className="text-[1.0625rem] leading-[1.55]">
      <H className="stands text-[1.125rem]">You need, on {OS_NAME[os]}</H>
      <ul className="mt-2 list-disc space-y-1 pl-5 marker:text-ink-2">
        {needs.map((need, i) => (
          <li key={i} className="pl-1">
            {need}
          </li>
        ))}
      </ul>
      {install && <Commands lines={install} label="Copy" className="mt-3" />}
      <H className="stands mt-7 text-[1.125rem]">Build it</H>
      <Commands lines={SOURCE_COMMANDS} className="mt-3" />
      <p className="mt-4 text-pretty">
        Then look in{" "}
        <span className="whitespace-nowrap">
          <Code>src-tauri/target/release/bundle</Code>.
        </span>{" "}
        {built} The first pages of <A to="/docs">the docs</A> go on from there.
      </p>
    </div>
  );
}
