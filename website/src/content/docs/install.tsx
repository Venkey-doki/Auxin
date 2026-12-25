import { A, B, Code, Commands, DocTable, H3, List, Note, P, Steps } from "@/components/doc";
import { SOURCE_COMMANDS } from "@/lib/release";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "install",
  name: "Install Auxin",
  title: "Install Auxin",
  lede: "Build Auxin from source with a few commands. The download page has the files once there is a release.",
  sections: [
    {
      id: "needs",
      title: "What you need first",
      body: (
        <>
          <P>
            On every system: <A to="https://git-scm.com">Git</A>, <A to="https://rustup.rs">Rust</A> (stable) and <A to="https://nodejs.org">Node</A> 22.12 or
            newer. And then:
          </P>
          <DocTable
            head={["System", "Also needed"]}
            rows={[
              [
                "macOS",
                <>
                  The Xcode Command Line Tools: <Code>xcode-select --install</Code>
                </>,
              ],
              ["Windows", "The Microsoft C++ Build Tools, with the workload “Desktop development with C++”"],
              [
                "Linux",
                <>
                  A C compiler, <Code>lsof</Code> and the libraries the window is built with
                </>,
              ],
            ]}
          />
          <P>On Debian and Ubuntu, this installs what Linux needs:</P>
          <Commands
            lines={["sudo apt install build-essential lsof libwebkit2gtk-4.1-dev \\", "  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev"]}
          />
        </>
      ),
      find: "requirements prerequisites xcode rust node fedora",
    },
    {
      id: "build",
      title: "Build it",
      body: (
        <>
          <Commands lines={SOURCE_COMMANDS} />
          <P>
            The first build compiles everything, so it takes a while. The app and its installers end up in <Code>src-tauri/target/release/bundle</Code>.
          </P>
          <Note>
            Use <Code>npm run build:app</Code>, not <Code>npm run tauri build</Code>. Only the first one puts the <Code>auxin</Code> command into the app.
          </Note>
          <P>
            To work on Auxin itself, run <Code>npm run tauri dev</Code>. It builds a version that reloads as you edit it, and opens it.
          </P>
        </>
      ),
    },
    {
      id: "open",
      title: "Open it for the first time",
      body: (
        <>
          <DocTable
            head={["System", "In the bundle folder"]}
            rows={[
              [
                "macOS",
                <>
                  Open the disk image in <Code>dmg</Code> and drag Auxin into Applications.
                </>,
              ],
              [
                "Windows",
                <>
                  Run the installer in <Code>nsis</Code> or <Code>msi</Code>.
                </>,
              ],
              [
                "Linux",
                <>
                  Install the package in <Code>deb</Code> or <Code>rpm</Code> with your package manager. They bring <Code>lsof</Code> along.
                </>,
              ],
            ]}
          />
          <Steps
            items={[
              {
                title: "Open your folder",
                body: (
                  <P>
                    Choose <B>Open folder…</B> and pick the folder that holds your repos. <A to="/docs/workspace">Open your workspace</A> says what Auxin finds
                    there.
                  </P>
                ),
              },
              {
                title: "Install the command, if you like",
                body: (
                  <P>
                    The <A to="/docs/auxin-command">auxin command</A> starts services and runs flows from your terminal.
                  </P>
                ),
              },
            ]}
          />
          <P>
            Auxin isn't signed by Apple or Microsoft yet. That matters for apps you download, not for one you built on the same machine. The{" "}
            <A to="/download">download page</A> has the files and the first-launch steps once there is a release.
          </P>
        </>
      ),
      find: "gatekeeper smartscreen unsigned damaged dmg deb rpm exe msi",
    },
    {
      id: "try",
      title: "Look at it without building",
      body: (
        <>
          <P>
            The <A to="/">front page</A> has the real interface running on sample services. With only Git and Node you can run the same on your machine. The
            last command prints an address to open in your browser:
          </P>
          <Commands lines={[...SOURCE_COMMANDS.slice(0, 3), "npm run dev"]} />
        </>
      ),
      find: "demo preview",
    },
    {
      id: "update",
      title: "Update or remove it",
      body: (
        <>
          <P>Auxin doesn't look for updates. To get a newer version, build it again:</P>
          <Commands lines={["git pull", "npm install", "npm run build:app"]} />
          <P>
            Then quit Auxin and install the new build over the old one, as in <A to="#open">Open it for the first time</A>.
          </P>
          <P>
            On Linux, the package manager can keep the old one, because both builds may have the same version number. Then add <Code>--reinstall</Code> to{" "}
            <Code>apt install</Code>, or use <Code>dnf reinstall</Code> instead of <Code>dnf install</Code>.
          </P>
          <H3>To remove it</H3>
          <List
            items={[
              "Quit Auxin and delete the app, or uninstall the package.",
              <>
                Delete <Code>~/.local/bin/auxin</Code> if you installed the command (<Code>auxin.cmd</Code> on Windows).
              </>,
              <>
                Delete its settings folder. <A to="/docs/files#machine">Files and privacy</A> says where that is.
              </>,
              <>
                Flows and environments are in the <Code>.auxin</Code> folder of each workspace. They are yours to keep or delete.
              </>,
            ]}
          />
        </>
      ),
      find: "uninstall upgrade new version",
    },
  ],
};
