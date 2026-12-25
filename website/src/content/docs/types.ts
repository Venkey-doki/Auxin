import type { ReactNode } from "react";

export interface DocSection {
  /** For links: short, lower case, and never changed again. */
  id: string;
  title: string;
  body: ReactNode;
  /** More words that the search should find this section by. Its title and its text are found anyway. */
  find?: string;
}
export interface DocPage {
  slug: string;
  /** In the menu: two to four words. */
  name: string;
  title: string;
  /** One or two sentences under the title. Also what a search result says about the page. */
  lede: string;
  /** What comes before the first section. */
  intro?: ReactNode;
  sections: DocSection[];
}
export interface DocGroup {
  name: string;
  pages: DocPage[];
}
