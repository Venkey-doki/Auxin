import { isValidElement, type ReactNode } from "react";
import { docPath, DOCS } from "./index";

/** The words in a page's JSX, wherever they stand: between the tags, or in the lines of a command, the rows of a table, the text of a file. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (isValidElement(node)) {
    const { className: _, to: __, id: ___, first: ____, label: _____, ...said } = node.props as Record<string, ReactNode>;
    return Object.values(said).map(textOf).join(" ");
  }
  // The items of <Steps>.
  if (node && typeof node === "object") return Object.values(node).map(textOf).join(" ");
  return "";
}

export interface Entry {
  to: string;
  page: string;
  group: string;
  /** Empty for the page itself. */
  section: string;
  text: string;
  /** More words to find it by, which are not on the page. */
  more: string;
}
export interface Hit extends Entry {
  /** The words around what was found, cut at the found word: before, found, after. */
  around?: [string, string, string];
}

let entries: Entry[] | undefined;
const read = () =>
  (entries ??= DOCS.flatMap((g) =>
    g.pages.flatMap((p) => {
      const tidy = (...parts: ReactNode[]) =>
        parts
          .map(textOf)
          .join(" ")
          .replace(/\s+/g, " ")
          .replace(/ ([.,:;)])/g, "$1")
          .trim();
      const at = { page: p.name, group: g.name };
      return [
        { ...at, to: docPath(p), section: "", text: tidy(p.title + ".", p.lede, p.intro), more: "" },
        ...p.sections.map((s) => ({ ...at, to: `${docPath(p)}#${s.id}`, section: s.title, text: tidy(s.body), more: s.find ?? "" })),
      ];
    }),
  ));

/** Every word has to be found. A name counts for more than a heading, and a heading for more than the text. */
export function search(query: string, most = 24): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return read().filter((e) => !e.section);
  const found: { hit: Hit; score: number }[] = [];
  for (const e of read()) {
    const [page, section, text] = [e.page, e.section, `${e.text} ${e.more}`].map((s) => s.toLowerCase());
    let score = 0;
    for (const w of words) {
      const start = (s: string) => s.startsWith(w) || s.includes(` ${w}`);
      const s =
        (start(section) ? 6 : section.includes(w) ? 3 : 0) +
        (start(page) ? (e.section ? 1 : 9) : page.includes(w) && !e.section ? 3 : 0) +
        (start(text) ? 2 : text.includes(w) ? 1 : 0);
      // The page's name alone does not make every section of it a result.
      if (!s || (e.section && !section.includes(w) && !text.includes(w))) {
        score = 0;
        break;
      }
      score += s;
    }
    if (!score) continue;
    const at = e.text.toLowerCase().indexOf(words[0]);
    const from = at < 34 ? 0 : e.text.indexOf(" ", at - 34) + 1;
    found.push({
      score,
      hit: {
        ...e,
        around:
          at >= 0
            ? [(from ? "… " : "") + e.text.slice(from, at), e.text.slice(at, at + words[0].length), e.text.slice(at + words[0].length, at + 90)]
            : undefined,
      },
    });
  }
  return found
    .sort((a, b) => b.score - a.score)
    .slice(0, most)
    .map((f) => f.hit);
}
