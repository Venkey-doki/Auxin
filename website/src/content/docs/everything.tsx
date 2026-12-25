import { FeatureFilter, FeatureList, PARTS } from "@/components/FeatureList";
import type { FeatureGroup } from "@/lib/features";
import type { DocPage } from "./types";

/** What the docs' search finds a part by, as it sees no text inside of components. */
const said = (groups: FeatureGroup[]) => groups.flatMap((g) => [g.title, ...g.items.flatMap((f) => [f.name + ".", f.body, f.token ?? ""])]).join(" ");

export const page: DocPage = {
  slug: "everything",
  name: "Everything Auxin does",
  title: "Everything Auxin does",
  lede: "All of it, by area, with the words you would see in the app.",
  intro: <FeatureFilter />,
  sections: PARTS.map(({ id, title, lede, groups }) => ({ id, title, body: <FeatureList lede={lede} groups={groups} />, find: said(groups) })),
};
