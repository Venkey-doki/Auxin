import { B, Code, Keys, P } from "@/components/doc";
import type { DocPage } from "./types";

export const page: DocPage = {
  slug: "auxin-command",
  name: "The auxin command",
  title: "The auxin command",
  lede: "Control the open app from your terminal.",
  sections: [
    {
      id: "install",
      title: "Install it",
      // The app's tests read this file: it has to name the menu entry and both shortcuts (src/components/CommandPalette.test.tsx).
      body: (
        <P>
          Pick <B>Install command line tool</B> in the command palette (<Keys exact>⌘K</Keys> on a Mac, <Keys exact>Ctrl+K</Keys> on Windows and Linux), or in
          the Auxin menu on macOS. It goes into <Code>~/.local/bin</Code>, and Auxin tells you if your terminal won't find it there.
        </P>
      ),
    },
  ],
};
