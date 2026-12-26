/**
 * The docs. Each page is a file of its own in this folder that exports `page` (see types.ts): write it with the parts in
 * components/doc.tsx, like start-in-order.tsx. This list is only the menu: its groups, and the order of the pages for "Next".
 */
import type { DocGroup, DocPage } from "./types";
import { page as agents } from "./agents-and-models";
import { page as command } from "./auxin-command";
import { page as checks } from "./checks";
import { page as environments } from "./environments";
import { page as everything } from "./everything";
import { page as files } from "./files";
import { page as fix } from "./fix-a-command";
import { page as flows } from "./flows";
import { page as groups } from "./groups";
import { page as help } from "./help";
import { page as install } from "./install";
import { page as keyboard } from "./keyboard";
import { page as limits } from "./limits";
import { page as map } from "./map";
import { page as opentelemetry } from "./opentelemetry";
import { page as queues } from "./queues";
import { page as ready } from "./ready-when";
import { page as scripts } from "./scripts";
import { page as order } from "./start-in-order";
import { page as start } from "./start-services";
import { page as trace } from "./trace";
import { page as traces } from "./traces";
import { page as what } from "./what-auxin-is";
import { page as workspace } from "./workspace";

export const DOCS: DocGroup[] = [
  { name: "Start", pages: [what, install, workspace, start, fix] },
  { name: "Run together", pages: [groups, order, ready] },
  { name: "Follow requests", pages: [flows, environments, checks, trace, opentelemetry, queues, agents, traces, map] },
  { name: "Terminal", pages: [command, scripts] },
  { name: "Reference", pages: [everything, files, keyboard, limits, help] },
];

export const PAGES: DocPage[] = DOCS.flatMap((g) => g.pages);

/** The first page is the docs' own address. */
export const docPath = (page: DocPage) => (page === PAGES[0] ? "/docs" : `/docs/${page.slug}`);
