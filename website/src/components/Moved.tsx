import { Navigate, useLocation, useParams } from "react-router";

/** Where the guide's parts went. */
const GUIDE: Record<string, string> = {
  install: "/docs/install",
  workspace: "/docs/workspace",
  run: "/docs/start-services",
  commands: "/docs/fix-a-command",
  groups: "/docs/groups",
  keys: "/docs/keyboard",
  flows: "/docs/flows",
  trace: "/docs/trace",
  map: "/docs/map",
  envs: "/docs/environments",
  terminal: "/docs/auxin-command",
  files: "/docs/files",
  help: "/docs/help",
};

/** Links to the pages of the earlier website still lead to what they were about. */
export function MovedGuide() {
  const { hash } = useLocation();
  return <Navigate replace to={GUIDE[hash.slice(1)] ?? "/docs"} />;
}
/** The four areas (run, flows, trace, map) are the sections of one page now. */
export function MovedFeatures() {
  const { slug } = useParams();
  return <Navigate replace to={{ pathname: "/docs/everything", hash: slug }} />;
}
