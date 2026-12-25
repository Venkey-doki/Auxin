/**
 * The worked examples, from easy to hard. Each is a file of its own; the files a reader copies are real ones in files/, so that they can
 * be run and checked as they stand. The times and lines in `way` come from runs of those files.
 */
import { example as agent } from "./agent";
import { example as checkout } from "./checkout";
import { example as jobs } from "./jobs";
import { example as script } from "./script";
import { example as shop } from "./shop";
import { example as sqs } from "./sqs";
import type { Example } from "./types";

export const EXAMPLES: Example[] = [shop, checkout, jobs, sqs, agent, script];
export const examplePath = (e: Example) => `/examples/${e.slug}`;
