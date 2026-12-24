import { Download as DownloadIcon, ExternalLink } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Command, Ident, Stamp, cx, steelClass } from "../components/ui";
import { OS_NAME, REPO_URL, SOURCE_COMMANDS, detectOS, downloadsFor, formatSize, useRelease, type OS } from "../lib/release";

const OS_COLOR: Record<OS, string> = { mac: "#7aa2f7", windows: "#4fc8d8", linux: "#9fd36c" };
const ORDER: OS[] = ["mac", "windows", "linux"];

const STEPS: Record<OS, { title: string; body: ReactNode; cmd?: string[] }[]> = {
  mac: [
    { title: "Open the disk image", body: "Drag Auxin into Applications." },
    {
      title: "Open it once from System Settings",
      body: (
        <>
          Auxin isn't signed by Apple, so the first launch is blocked. Open Auxin, close the warning, then go to <b>System Settings → Privacy &amp; Security</b>
          , scroll to <b>Security</b>, and choose <b>Open Anyway</b>. macOS asks for your password once; after that Auxin opens normally.
        </>
      ),
    },
    {
      title: "If macOS says the app is damaged",
      body: "That's the same block with a misleading message. Remove the download flag, then open Auxin again:",
      cmd: ["xattr -dr com.apple.quarantine /Applications/Auxin.app"],
    },
  ],
  windows: [
    { title: "Run the installer", body: "The .exe installs Auxin for your user; the .msi is there for managed machines." },
    {
      title: "If SmartScreen warns you",
      body: (
        <>
          Auxin isn't code-signed yet, so Windows may show <b>Windows protected your PC</b>. Choose <b>More info</b>, then <b>Run anyway</b>.
        </>
      ),
    },
    {
      title: "WebView2",
      body: "Auxin draws its window with Microsoft Edge WebView2, which Windows 10 and 11 already include. If it's missing, the installer fetches it.",
    },
  ],
  linux: [
    { title: "AppImage: any distribution", body: "Make it executable and run it:", cmd: ["chmod +x Auxin_*.AppImage", "./Auxin_*.AppImage"] },
    { title: "Debian, Ubuntu", body: "Install the .deb with apt, which pulls in the WebKitGTK libraries it needs:", cmd: ["sudo apt install ./Auxin_*.deb"] },
    { title: "Fedora, RHEL", body: "Install the .rpm with dnf:", cmd: ["sudo dnf install ./Auxin-*.rpm"] },
  ],
};

const PREREQS: Record<OS, string> = {
  mac: "Xcode Command Line Tools (xcode-select --install), Rust (rustup.rs) and Node 22.12 or newer.",
  windows: "Microsoft C++ Build Tools with the Desktop development with C++ workload, Rust (rustup.rs) and Node 22.12 or newer.",
  linux:
    "Rust (rustup.rs), Node 22.12 or newer, and the WebKitGTK packages: libwebkit2gtk-4.1-dev, libxdo-dev, libssl-dev, libayatana-appindicator3-dev, librsvg2-dev.",
};

export function Download() {
  const rel = useRelease();
  const detected = useMemo(() => detectOS(), []);
  const [os, setOs] = useState<OS>(detected ?? "mac");
  const reduce = useReducedMotion();
  useEffect(() => {
    document.title = "Download Auxin";
  }, []);
  const files = rel ? downloadsFor(os, rel.assets) : [];
  const state =
    rel === undefined
      ? { s: "starting" as const, t: "Checking" }
      : files.length
        ? { s: "running" as const, t: "Ready" }
        : { s: "stopped" as const, t: "Unreleased" };

  return (
    <>
      <section className="px-[clamp(16px,3vw,32px)] pt-[clamp(48px,7vw,96px)] pb-8">
        <h1 className="font-display text-[clamp(2.6rem,5.4vw,4.4rem)] leading-none font-extrabold tracking-[-0.04em]">Download Auxin</h1>
        <p className="mt-3.5 max-w-[60ch] text-base leading-[1.6] text-fg-2">
          {rel === undefined && "Checking GitHub for the latest release…"}
          {rel === null && "No release has been published yet. Until the first one, build Auxin from source below: a few minutes with Rust and Node installed."}
          {rel && (
            <>
              Auxin <span className="font-mono">{rel.version}</span> for macOS, Windows and Linux.{" "}
              <a href={rel.url} className="text-fg underline">
                Release notes
              </a>
            </>
          )}
        </p>
      </section>

      <section aria-label="Your system" className="px-[clamp(16px,3vw,32px)]">
        <div role="tablist" aria-label="Operating system" className="inline-flex rounded-md border border-line bg-rail p-0.5">
          {ORDER.map((o) => (
            <button
              key={o}
              role="tab"
              id={`tab-${o}`}
              aria-selected={os === o}
              aria-controls="os-panel"
              onClick={() => setOs(o)}
              onKeyDown={(e) => {
                const i = ORDER.indexOf(o) + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0);
                if (i !== ORDER.indexOf(o)) {
                  const next = ORDER[(i + ORDER.length) % ORDER.length];
                  setOs(next);
                  document.getElementById(`tab-${next}`)?.focus();
                }
              }}
              tabIndex={os === o ? 0 : -1}
              className={cx(
                "flex h-8 items-center gap-2 rounded-[4px] px-3.5 text-[13.5px] font-medium transition-colors",
                os === o ? "bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]" : "text-fg-3 hover:text-fg-2",
              )}
            >
              {OS_NAME[o]}
              {o === detected && (
                <>
                  <span aria-hidden className="font-mono text-[11px] text-fg-3">
                    yours
                  </span>
                  <span className="sr-only">(your system)</span>
                </>
              )}
            </button>
          ))}
        </div>

        <motion.div
          key={os}
          id="os-panel"
          role="tabpanel"
          aria-labelledby={`tab-${os}`}
          className="mt-5"
          initial={reduce ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
        >
          <div className="rail-bar" />
          <div className="grid gap-px bg-line lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <article className="flex flex-col bg-rail">
              <header className="on-paper flex min-h-[52px] items-center gap-2.5 bg-paper px-3.5 text-ink">
                <Ident color={OS_COLOR[os]} className="h-5" />
                <h2 className="text-[19px] leading-none font-bold tracking-tight">{OS_NAME[os]}</h2>
                <span className="flex-1" />
                <Stamp state={state.s}>{state.t}</Stamp>
              </header>
              <div className="grid gap-3 p-4">
                {files.map(({ label, asset }, i) => (
                  <a
                    key={asset.url}
                    href={asset.url}
                    className={cx(
                      "group grid gap-0.5 rounded-md border p-3",
                      i === 0 ? "border-paper bg-paper text-ink hover:bg-paper-hi" : "border-line-strong hover:bg-surface-2",
                    )}
                  >
                    <span className="flex items-center gap-2 text-[15px] font-semibold">
                      <DownloadIcon className="size-4" /> {label}
                    </span>
                    <span className={cx("font-mono text-xs break-all", i === 0 ? "text-ink-2" : "text-fg-3")}>
                      {asset.name} · {formatSize(asset.size)}
                    </span>
                  </a>
                ))}
                {rel !== undefined && !files.length && (
                  <p className="text-[14.5px] leading-[1.6] text-fg-2">
                    {rel ? `Release ${rel.version} has no ${OS_NAME[os]} file.` : "Nothing to download yet."}{" "}
                    <a href="#source" className="text-fg underline">
                      Build from source
                    </a>{" "}
                    instead, or{" "}
                    <a href={`${REPO_URL}/releases`} className="text-fg underline">
                      watch the releases
                    </a>
                    .
                  </p>
                )}
                <a href={`${REPO_URL}/releases`} className="mt-1 inline-flex items-center gap-1.5 text-[13px] text-fg-2 hover:text-fg hover:underline">
                  All releases on GitHub <ExternalLink className="size-3" />
                </a>
              </div>
            </article>

            <section aria-labelledby="steps-h" className="bg-rail p-[clamp(16px,2.4vw,28px)]">
              <h2 id="steps-h" className="label">
                Install on {OS_NAME[os]}
              </h2>
              {rel !== undefined && !files.length && (
                <p className="mt-2 text-[14px] leading-[1.6] text-fg-2">
                  These steps are for when a release is published. Until then,{" "}
                  <a href="#source" className="text-fg underline">
                    build from source
                  </a>
                  .
                </p>
              )}
              <ol className="relative mt-4 grid gap-6">
                <span aria-hidden className="absolute top-3 bottom-3 left-[11.5px] w-px bg-line-strong" />
                {STEPS[os].map((s, i) => (
                  <li key={s.title} className="relative grid grid-cols-[24px_minmax(0,1fr)] gap-3.5">
                    <span className="z-10 grid size-6 place-items-center rounded-full bg-surface-3 font-mono text-xs font-semibold text-fg ring-1 ring-line-strong">
                      {i + 1}
                    </span>
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold">{s.title}</h3>
                      <p className="mt-1 max-w-[62ch] text-[14.5px] leading-[1.6] text-fg-2 [&_b]:font-semibold [&_b]:text-fg">{s.body}</p>
                      {s.cmd && (
                        <div className="mt-2.5">
                          <Command lines={s.cmd} />
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </motion.div>
      </section>

      <section id="source" aria-labelledby="source-h" className="px-[clamp(16px,3vw,32px)] py-[clamp(56px,8vw,112px)]">
        <h2 id="source-h" className="text-[clamp(1.6rem,2.8vw,2.2rem)] leading-[1.15] font-bold tracking-[-0.03em]">
          Build from source
        </h2>
        <p className="mt-3 max-w-[64ch] text-[15px] leading-[1.6] text-fg-2">
          <b className="font-semibold text-fg">You'll need:</b> {PREREQS[os]}
        </p>
        <div className="mt-4 max-w-[760px]">
          <Command lines={SOURCE_COMMANDS} />
        </div>
        <p className="mt-3 max-w-[64ch] text-[14.5px] leading-[1.6] text-fg-2">
          The app lands in <code className="rounded bg-surface-2 px-1.5 py-px text-[0.86em] text-fg">src-tauri/target/release/bundle/</code>, with the{" "}
          <Link to="/guide#terminal" className="text-fg underline">
            auxin command
          </Link>{" "}
          in it. To work on Auxin itself, run <code className="rounded bg-surface-2 px-1.5 py-px text-[0.86em] text-fg">npm run tauri dev</code> instead, and
          see{" "}
          <a href={`${REPO_URL}/blob/main/CONTRIBUTING.md`} className="text-fg underline">
            CONTRIBUTING.md
          </a>
          .
        </p>
        <a href={REPO_URL} className={steelClass("default", "mt-5")}>
          Source on GitHub <ExternalLink />
        </a>
      </section>
    </>
  );
}
