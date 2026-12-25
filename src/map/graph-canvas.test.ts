import { describe, expect, it } from "vitest";
import { fitTo, NODE_H, NODE_W, placeBeside } from "./GraphCanvas";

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

describe("fitTo", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => at((i % 2) * 320, i * 110));

  it.each([
    ["a flow's map, which is low", 1088, 280, rows(4)],
    ["a single service", 1088, 280, rows(1)],
    ["the whole project", 1088, 808, rows(9)],
    ["a narrow window", 500, 280, rows(3)],
  ])("shows every node, clear of the buttons at the top: %s", (_, width, height, nodes) => {
    const { x, y, k } = fitTo(nodes, width, height);
    for (const n of nodes) {
      const [left, top] = [x + n.x * k, y + n.y * k];
      // The buttons end 40 px from the top, and the time of a run stands above a node.
      expect(top - 16 * k).toBeGreaterThanOrEqual(40);
      expect(top + NODE_H * k).toBeLessThan(height);
      expect(left).toBeGreaterThan(0);
      expect(left + NODE_W * k).toBeLessThan(width);
    }
  });
});
