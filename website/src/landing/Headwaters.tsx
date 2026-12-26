import type { CSSProperties } from "react";
import { Link } from "react-router";
import { Ring } from "@/components/Ring";
import { Way } from "@/components/Way";
import { cn } from "@/lib/utils";

/**
 * Files that src-tauri/src/scan.rs reads in a repo, the command it suggests for each, and why. Keep them true to it.
 * `at` is the spring's place on a wide page: % from the left, and px from the top of the section. `near` is its place on a narrow one, in px from the left.
 */
const SPRINGS: { file: string; folder: string; command: string; why: string; at: [number, number]; near: number }[] = [
  {
    file: "main_local.py",
    folder: "orders-service",
    command: "python main_local.py",
    why: "The file starts its own server, so it comes before a plain uvicorn command.",
    at: [77, 146],
    near: 92,
  },
  {
    file: "package.json",
    folder: "web",
    command: "npm run dev",
    why: "Its scripts include dev. With a pnpm lockfile it would be pnpm dev.",
    at: [47, 292],
    near: 66,
  },
  {
    file: "Cargo.toml",
    folder: "search-service",
    command: "cargo run",
    why: "A Rust package starts with cargo run.",
    at: [86.5, 318],
    near: 112,
  },
  {
    file: "go.mod",
    folder: "shipping-service",
    command: "go run .",
    why: "A Go module starts with go run.",
    at: [50, 470],
    near: 74,
  },
  {
    file: "pom.xml",
    folder: "billing-service",
    command: "./mvnw spring-boot:run",
    why: "The folder has its own Maven wrapper. Without one it would be mvn.",
    at: [80, 508],
    near: 104,
  },
  {
    file: "Procfile",
    folder: "email-worker",
    command: "python worker.py",
    why: "The Procfile has the line worker: python worker.py. A Procfile comes before every guess.",
    at: [45, 650],
    near: 70,
  },
  {
    file: "Makefile",
    folder: "pricing-model",
    command: "make dev",
    why: "It has a target called dev. Targets called run, start, serve, up and local count too.",
    at: [87, 690],
    near: 116,
  },
  {
    file: "docker-compose.yml",
    folder: "postgres",
    command: "docker compose up",
    why: "Nothing else in the folder can be started, so the compose file is what runs.",
    at: [29, 906],
    near: 80,
  },
];

/** Finding the services: every file is a spring, and all of them run into the one river. */
export function Headwaters({ lit, onLight }: { lit: number; onLight: (i: number) => void }) {
  const s = SPRINGS[lit];
  return (
    <section aria-labelledby="find-title" className="relative pt-40 pr-5 pl-[2.9rem] sm:pl-20 wide:h-[1000px] wide:pt-[270px] wide:pr-0 wide:pl-[5vw]">
      <Way bend className="max-wide:hidden wide:top-[380px] wide:left-[70%]" />
      <Way bend className="max-wide:hidden wide:top-[600px] wide:left-[67%]" />
      <Way bend className="max-wide:hidden wide:top-[850px] wide:left-[61%]" />
      <div data-land="left" data-apart="" className="land relative max-wide:pt-8 wide:w-[31.5vw]">
        <h2 id="find-title" tabIndex={-1} className="section-title">
          Your repos already say how they start
        </h2>
        <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-normal text-pretty">
          So there is nothing to set up first. Open the folder, and Auxin reads the files that are in it, finds the services, and gives each one a command. You
          change it only where the guess is wrong.
        </p>
        <div className="mt-7 min-h-[9.5rem] max-wide:hidden" aria-live="polite">
          <p className="text-[15px] text-ink-2">
            <span className="stands text-ink">{s.folder}</span> starts with
          </p>
          <p key={s.file} className="reading mt-1 font-mono text-[1.0625rem] font-semibold">
            {s.command}
          </p>
          <p className="mt-2 max-w-[24rem] text-[15px] leading-normal text-ink-2">{s.why}</p>
        </div>
      </div>
      <ul aria-label="Files Auxin reads, and the command each one leads to" className="water max-wide:mt-24 max-wide:space-y-7">
        {SPRINGS.map((p, i) => (
          <li
            key={p.file}
            className="relative max-wide:ml-[calc(var(--near)-2.9rem)] sm:max-wide:ml-[calc((var(--near)-3.75rem)*4+2rem)] wide:absolute wide:top-(--y) wide:left-(--x)"
            style={{ "--x": `${p.at[0]}%`, "--y": `${p.at[1]}px`, "--near": `${p.near}px` } as CSSProperties}
          >
            <span data-spring="" className="pointer-events-none absolute top-[24px] left-0 size-0">
              <Ring
                state={lit === i ? "lit" : "still"}
                color="var(--color-paper)"
                hit={lit === i ? 1 : 0}
                className="absolute -top-[30px] -left-[30px] scale-[0.82]"
              />
            </span>
            <button
              data-keep=""
              type="button"
              aria-pressed={lit === i}
              onPointerEnter={(e) => e.pointerType !== "touch" && onLight(i)}
              onFocus={() => onLight(i)}
              onClick={() => onLight(i)}
              className="relative -left-4 block min-h-12 cursor-pointer rounded-[4px] py-1 pr-2 pl-8 text-left whitespace-nowrap"
            >
              <span className="block font-mono text-[14px] leading-[1.35] font-semibold">{p.file}</span>
              <span className={cn("block font-mono text-[13px] leading-[1.5] transition-colors", lit === i ? "text-fg" : "text-fg-2")}>{p.command}</span>
            </button>
            <p data-keep="" className="max-w-[17rem] pl-4 text-[14.5px] leading-[1.4] text-fg-2 wide:hidden">
              <span className="stands text-fg">{p.folder}.</span> {p.why}
            </p>
          </li>
        ))}
      </ul>
      <p className="water moves pointer-events-none absolute top-[838px] left-[73%] w-[15rem] text-[16px] leading-[1.35] text-fg-2 max-wide:hidden">
        <span data-keep="">
          A sample folder. Yours can hold{" "}
          <Link to="/docs/workspace" className="link pointer-events-auto text-fg">
            other kinds
          </Link>{" "}
          too.
        </span>
      </p>
    </section>
  );
}
