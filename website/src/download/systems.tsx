import type { ReactNode } from "react";
import { A, B, Code } from "@/components/doc";
import type { OS } from "@/lib/release";

const rust = (
  <>
    <A to="https://rustup.rs">Rust</A>, the stable version
  </>
);
const node = (
  <>
    <A to="https://nodejs.org">Node</A> 22.12 or newer
  </>
);

const git = <A to="https://git-scm.com">Git</A>;

interface System {
  /** Where it is less tried than on macOS: how far it has been. */
  tried?: string;
  /** What building Auxin needs. */
  needs: ReactNode[];
  /** Commands that install some of it. */
  install?: string[];
  /** Where the finished app is, in src-tauri/target/release/bundle. */
  built: ReactNode;
  /** How to install a downloaded file. */
  steps: { title: string; body: ReactNode; commands?: string[] }[];
}

export const SYSTEMS: Record<OS, System> = {
  mac: {
    needs: ["Xcode Command Line Tools", rust, node],
    install: ["xcode-select --install"],
    built: (
      <>
        <Code>macos/Auxin.app</Code> is the app. Move it to Applications.
      </>
    ),
    steps: [
      { title: "Open the disk image", body: "Drag Auxin into Applications." },
      {
        title: "Allow it once",
        body: (
          <>
            Auxin is not signed by Apple, so macOS blocks the first launch. Open Auxin and close the warning. Then go to{" "}
            <B>System Settings, Privacy &amp; Security</B>, scroll to <B>Security</B>, and choose <B>Open Anyway</B>. After that it opens like any other app.
          </>
        ),
      },
      {
        title: "If macOS says the app is damaged",
        body: "It is the same block, with a misleading message. Take the download mark off the app, then open it again:",
        commands: ["xattr -dr com.apple.quarantine /Applications/Auxin.app"],
      },
    ],
  },
  windows: {
    tried: "Auxin has not been tried on a Windows PC yet. The Windows version has only been compiled on another system and run there under Wine.",
    needs: [
      <>
        <A to="https://visualstudio.microsoft.com/visual-cpp-build-tools/">Microsoft C++ Build Tools</A> with <B>Desktop development with C++</B>
      </>,
      git,
      rust,
      node,
    ],
    built: (
      <>
        The installers are in <Code>nsis</Code> and <Code>msi</Code>. Run one of them.
      </>
    ),
    steps: [
      { title: "Run the installer", body: "Take the .exe if you are not sure. The .msi is there for machines that somebody else manages." },
      {
        title: "If Windows warns you",
        body: (
          <>
            Auxin is not signed yet, so you may see <B>Windows protected your PC</B>. Choose <B>More info</B>, then <B>Run anyway</B>.
          </>
        ),
      },
      {
        title: "If WebView2 is missing",
        body: "Auxin draws its window with Microsoft Edge WebView2. Windows 11 has it, and so has an up-to-date Windows 10. If yours doesn’t, the installer fetches it.",
      },
    ],
  },
  linux: {
    tried: "On Linux, Auxin has so far been installed and run on Debian only, for arm64 and in Docker.",
    needs: [git, rust, node, "A C compiler, lsof and the libraries Auxin is built against. On Debian and Ubuntu:"],
    install: ["sudo apt install build-essential lsof libwebkit2gtk-4.1-dev \\", "  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev"],
    built: (
      <>
        The packages are in <Code>deb</Code> and <Code>rpm</Code>. Install the one for your system.
      </>
    ),
    steps: [
      {
        title: "On Debian and Ubuntu",
        body: "Install the .deb with apt. It brings what Auxin needs.",
        commands: ["sudo apt install ./Auxin*.deb"],
      },
      { title: "On Fedora and RHEL", body: "Install the .rpm with dnf.", commands: ["sudo dnf install ./Auxin*.rpm"] },
      {
        title: "On any other distribution",
        body: "Make the AppImage executable and run it. Install lsof too: Auxin asks it which ports a service listens on.",
        commands: ["chmod +x Auxin*.AppImage", "./Auxin*.AppImage"],
      },
    ],
  },
};
