/** What Auxin is made of: the folders of the repository, as README.md lays them out. */
export const PARTS: { folder: string; name: string; made: string; what: string }[] = [
  {
    folder: "src",
    name: "The window",
    made: "React and TypeScript",
    what: "Everything you see: services and groups, logs, flows, the Map and the traces. It also takes a flow through its steps and checks the answers.",
  },
  {
    folder: "src-tauri",
    name: "The core",
    made: "Tauri 2 and Rust",
    what: "Finds the services in a folder, starts and stops their processes, and receives their traces.",
  },
  {
    folder: "src-tauri/helpers",
    name: "The start helpers",
    made: "JavaScript and Python",
    what: "Small files that are loaded into Node and Python services, so that they show their steps while they run. Each service has a switch for it.",
  },
  {
    folder: "cli",
    name: "The auxin command",
    made: "Rust",
    what: "A small program that asks the open app to do the work, so that your terminal and your scripts can use it.",
  },
  {
    folder: "website",
    name: "This website",
    made: "React and TypeScript",
    what: "It takes its colours from the app, and the app on the first page is the real window, on simulated services.",
  },
];
