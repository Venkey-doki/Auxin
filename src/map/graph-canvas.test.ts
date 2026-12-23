import { describe, expect, it } from "vitest";
import { NODE_H, NODE_W, placeBeside } from "./GraphCanvas";

const at = (x: number, y: number) => ({ x, y });

describe("placeBeside", () => {
  it("puts a node to the right of the one it belongs to, or below that when there's no room", () => {
    const services = { gw: at(0, 0), users: at(300, 0) };
    const pos = placeBeside(
      [
        { id: "redis", beside: "gw" },
        { id: "sqs", beside: "gw" },
        { id: "postgres", beside: "users" },
      ],
      services,
    );
    expect(pos.postgres.y).toBe(0);
    expect(pos.redis.x).toBe(pos.sqs.x);
    const all = Object.values(pos);
    expect(all).toHaveLength(5);
    const overlap = all.some((a, i) => all.some((b, j) => i < j && Math.abs(a.x - b.x) < NODE_W && Math.abs(a.y - b.y) < NODE_H));
    expect(overlap).toBe(false);
    // A link leaves on the right and arrives on the left, so there must be space for it.
    expect(pos.redis.x).toBeGreaterThan(NODE_W + 40);
    // The services stay where they are.
    expect(pos).toMatchObject(services);
  });

  it("doesn't move the nodes that are there when another one comes", () => {
    const services = { gw: at(0, 0), users: at(300, 0) };
    const redis = { id: "redis", beside: "gw" };
    const before = placeBeside([redis], services);
    expect(placeBeside([redis, { id: "sqs", beside: "gw" }], services)).toMatchObject(before);
  });
});
