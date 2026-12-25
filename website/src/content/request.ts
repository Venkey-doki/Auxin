/**
 * One sample request, POST /orders. Label it as a sample wherever it could be read as a measurement.
 * `at` and `took` are milliseconds; `waited` is time in a queue before a worker picked the message up.
 */
export interface Hop {
  id: string;
  service: string;
  kind: "service" | "store" | "queue" | "worker" | "model";
  did: string;
  at: number;
  took: number;
  waited?: number;
  /** What a model read and wrote, in the app's words. */
  tokens?: string;
  /** The app's identity colour for it: only ever a small mark, never a button or a link. */
  color: string;
}
export const HOPS: Hop[] = [
  { id: "gateway", service: "api-gateway", kind: "service", did: "received POST /orders", at: 0, took: 96, color: "#7aa2f7" },
  { id: "auth", service: "auth-service", kind: "service", did: "checked the token", at: 4, took: 11, color: "#c49bf2" },
  { id: "orders", service: "orders-service", kind: "service", did: "created order 1042", at: 18, took: 74, color: "#9fd36c" },
  { id: "redis", service: "redis", kind: "store", did: "stored cart:42", at: 41, took: 2, color: "#f08a9b" },
  { id: "queue", service: "emails", kind: "queue", did: "queued a message", at: 88, took: 3, color: "#a9b8d6" },
  { id: "worker", service: "email-worker", kind: "worker", did: "picked it up", at: 301, took: 640, waited: 210, color: "#e0b46c" },
  { id: "model", service: "gpt-4o-mini", kind: "model", did: "wrote the email", at: 322, took: 590, tokens: "412 in · 96 out", color: "#6fd6bd" },
];
/** When the last work ended: the worker's email, long after the caller had its answer. */
export const TOTAL_MS = 941;
/** When the caller had its answer. */
export const ANSWER_MS = HOPS[0].at + HOPS[0].took;

const worker = HOPS.find((h) => h.waited)!;
/** The wait in the queue: when it began, and how long it was. */
export const WAIT = { from: worker.at - worker.waited!, to: worker.at, ms: worker.waited! };
