// Builds the `auxin` command line tool for the app that `tauri build` is about to package, and
// puts it where the bundler looks for it (`externalBin` in src-tauri/release.conf.json).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import process from "node:process";

// From the Tauri CLI, so it's also right when the app is built for another CPU.
const target = process.env.TAURI_ENV_TARGET_TRIPLE;
if (!target) throw new Error("This is a step of `npm run build:app`. Run that instead.");

const build = ["build", "--release", "--locked", "--manifest-path", "cli/Cargo.toml", "--target", target];
const messages = execFileSync("cargo", [...build, "--message-format", "json-render-diagnostics"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
// Cargo says where it put the program: CARGO_TARGET_DIR and cargo's own settings can change that.
const { executable } = messages
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .find((message) => message.executable);

mkdirSync("src-tauri/binaries", { recursive: true });
copyFileSync(executable, `src-tauri/binaries/auxin-cli-${target}${target.includes("windows") ? ".exe" : ""}`);
