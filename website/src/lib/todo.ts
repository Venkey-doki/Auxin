/** Placeholders for what only the client can tell. They show in the dev server and never reach a published page (see vite.config.ts). */
export interface Todo {
  todo: string;
}
export const todo = (hint: string): Todo => ({ todo: hint });
export const isTodo = (value: unknown): value is Todo => typeof value === "object" && value !== null && "todo" in value;

export interface Place {
  label: string;
  /** The full address, with https:// */
  url: string;
}
export interface Developer {
  name: string;
  place?: string | Todo;
  role?: string | Todo;
  /** The path of a file in website/public. */
  photo?: string | Todo;
  bio?: (string | Todo)[];
  why?: string | Todo;
  github?: string | Todo;
  linkedin?: string | Todo;
  email?: string | Todo;
  x?: string | Todo;
  website?: string | Todo;
  more?: (Place | Todo)[];
}

/** The same without placeholders, and the names of the fields that still had one. */
export function withoutTodos<T extends object>(data: T) {
  const missing: string[] = [];
  const kept = Object.entries(data).flatMap(([field, value]: [string, unknown]) => {
    const still = Array.isArray(value) ? value.some(isTodo) : isTodo(value);
    if (still) missing.push(field);
    if (Array.isArray(value)) return [[field, value.filter((v) => !isTodo(v))]];
    return still ? [] : [[field, value]];
  });
  return { data: Object.fromEntries(kept) as T, missing };
}
