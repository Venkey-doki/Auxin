import { describe, expect, it } from "vitest";
import { detectPort, saysPortTaken } from "./util";

describe("detectPort", () => {
  it("finds the port a server announces", () => {
    const lines: [string, number][] = [
      ["Listening on http://localhost:3000", 3000],
      ["- Local:        http://localhost:3001", 3001],
      ["Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)", 8000],
      ["Tomcat started on port 8080 (http) with context path '/'", 8080],
      ['LOG:  listening on IPv4 address "0.0.0.0", port 5432', 5432],
      ["Unable to find an available port (tried 3000 on host localhost). Using alternative port 3001.", 3001],
    ];
    for (const [line, port] of lines) expect(detectPort(line), line).toBe(port);
  });

  it("ignores ports of things the service only uses", () => {
    for (const line of ["Server connected to Redis at localhost:6379", "Debugger listening on ws://127.0.0.1:9229/6c1f"]) {
      expect(detectPort(line), line).toBeUndefined();
    }
  });
});

describe("a port that is taken", () => {
  const TAKEN = [
    "Port 3000 is in use by process 4242, using available port 3001 instead.",
    "Something is already running on port 3000.",
    "Error: listen EADDRINUSE: address already in use 0.0.0.0:4000",
    "Error: listen EADDRINUSE: address already in use :::4000",
    "Error: listen EACCES: permission denied 0.0.0.0:80",
    "listen tcp 127.0.0.1:8080: bind: address already in use",
    "listen tcp 127.0.0.1:8080: bind: Only one usage of each socket address (protocol/network address/port) is normally permitted.",
    "Web server failed to start. Port 8080 was already in use.",
    "Identify and stop the process that's listening on port 8080 or configure this application to listen on another port.",
    "Port 5000 is in use by another program. Either identify and stop that program, or start the server with a different port.",
    "Port 6006 is not available. Would you like to run Storybook on port 6007 instead?",
    "Bind for 0.0.0.0:5432 failed: port is already allocated",
    "[ERROR] Connection in use: ('127.0.0.1', 8000)",
  ];

  it("is recognised, and not mistaken for the service's own", () => {
    for (const line of TAKEN) {
      expect(saysPortTaken(line), line).toBe(true);
      expect(detectPort(line), line).toBeUndefined();
    }
  });

  it("isn't seen in lines about something else", () => {
    const lines = [
      "Listening on http://localhost:3000",
      "Already up to date.",
      "Service `postgresql@16` already started, use `brew services restart postgresql@16` to restart.",
      "12 connections in use",
      "Seeding users: that email address is already in use, skipping",
      // The service runs on without its debugger.
      "Starting inspector on 127.0.0.1:9229 failed: address already in use",
    ];
    for (const line of lines) expect(saysPortTaken(line), line).toBe(false);
  });
});
