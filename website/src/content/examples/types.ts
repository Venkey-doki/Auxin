import type { ReactNode } from "react";
import type { Pt } from "@/chart/geo";

/** Something the example's request passes: a service, a store, a queue, a model. */
export interface Place {
  id: string;
  name: string;
  /** The same in one short word, for a phone. */
  short?: string;
  /** What it is, in one to four words. */
  about: string;
  kind: "service" | "queue";
  /** One of the app's identity colours. */
  color: string;
  /** Where it stands in the water beside the text, in percent. */
  at: Pt;
  /** Where its name stands from there. */
  label: "left" | "right" | "below" | "above";
}

/** A line that Auxin shows for the request, from a run of the example's own files. */
export interface Print {
  who: string;
  did: string;
  ms?: number;
  failed?: boolean;
}

/** The request's way: the places it passes in order, with bends (in percent) between them. */
export interface Stop {
  to: string;
  prints?: Print[];
  /** How long it lies there before it goes on, in ms, and what Auxin says about that. */
  waits?: { ms: number; print: Print };
}
export type Way = (Pt | Stop)[];

export interface Step {
  /** For links: short, lower case, and never changed again. */
  id: string;
  title: string;
  /** The places that come in with this step. */
  brings?: string[];
  body: ReactNode;
}

export interface Example {
  slug: string;
  title: string;
  /** On the page of all examples: what you build, in a sentence or two. */
  sentence: string;
  /** What it is made of, for the page of all examples: the gauges in the water beside it. */
  uses: { name: string; color: string; queue?: boolean }[];
  /** What has to be on your machine besides Auxin. */
  needs: string;
  lede: string;
  /** What you have at the end. */
  have: ReactNode[];
  /** Before the first step, if something has to be said there. */
  before?: ReactNode;
  steps: Step[];
  places: Place[];
  way: Way;
  /** The button that sends the request through the water. */
  send: string;
}
