import { afterEach, describe, expect, it, vi } from "vitest";
import {
  basename,
  composedContainer,
  deniedContainer,
  detectPorts,
  folderAt,
  folderKey,
  isAbsolute,
  joinPath,
  pathInside,
  refusedPort,
  shortPath,
  takenPorts,
  unfinishedContainer,
} from "./util";

describe("detectPorts", () => {
  it("finds the port a server announces", () => {
    const lines: [string, number][] = [
      ["Listening on http://localhost:3000", 3000],
      ["- Local:        http://localhost:3001", 3001],
      ["Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)", 8000],
      ["Tomcat started on port 8080 (http) with context path '/'", 8080],
      ['LOG:  listening on IPv4 address "0.0.0.0", port 5432', 5432],
      ["Unable to find an available port (tried 3000 on host localhost). Using alternative port 3001.", 3001],
      ["Server listening on :::3000", 3000],
      ["http server started on :8080", 8080],
    ];
    for (const [line, port] of lines) expect(detectPorts(line)[0], line).toBe(port);
  });

  it("ignores ports of things the service only uses", () => {
    for (const line of ["Server connected to Redis at localhost:6379", "Debugger listening on ws://127.0.0.1:9229/6c1f"]) {
      expect(detectPorts(line), line).toEqual([]);
    }
  });

  it("also finds one that needn't be the service's own: who is on it is for the system to say", () => {
    const lines: [string, number[]][] = [
      ["Port 3000 is in use by process 4242, using available port 3001 instead.", [3000, 3001]],
      ["Something is already running on port 3000.", [3000]],
      ["Worker started, polling localhost:7233", [7233]],
    ];
    for (const [line, ports] of lines) expect(detectPorts(line), line).toEqual(ports);
  });

  it("isn't fooled by times", () => {
    for (const line of ["server started at 12:30:45", "Ready in 1:20", "10:15 server ready"]) expect(detectPorts(line), line).toEqual([]);
  });
});

describe("refusedPort", () => {
  it("goes by the system's own error", () => {
    const lines: [string, number | undefined][] = [
      ["Error: listen EADDRINUSE: address already in use :::4000", 4000],
      ["Error: listen EADDRINUSE: address already in use 0.0.0.0:4000", 4000],
      ["listen tcp :8080: bind: address already in use", 8080],
      ["ERROR:    [Errno 48] error while attempting to bind on address ('127.0.0.1', 8000): address already in use", 8000],
      ["12:30:45 OSError: [Errno 98] Address already in use", 0],
      ["  code: 'EADDRINUSE',", 0],
      ['Error: Os { code: 98, kind: AddrInUse, message: "Address already in use" }', 0],
      ["2026-12-23 20:59:01,345 ERROR OSError: [Errno 98] Address already in use", 0],
      ["2026-12-23 20:59:01,345 [Errno 98] error while attempting to bind on address ('::1', 8000, 0, 0): address already in use", 8000],
      ["Failed to start http://localhost:3000: listen tcp :3001: bind: address already in use", 3001],
      ["Could not listen on port 3000: Address already in use (os error 48)", 3000],
      ["Listening on http://localhost:3000", undefined],
      ["Seeding users: that email address is already in use, skipping", undefined],
    ];
    for (const [line, port] of lines) expect(refusedPort(line), line).toBe(port);
  });
});

describe("deniedContainer", () => {
  it("finds the container that Docker can't give its port, and which port that is", () => {
    const failed = "Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint";
    const lines: [string, [string, number] | undefined][] = [
      // Docker 29.7. After "tail -n 1" that's all there is to see.
      [`${failed} infra-db-1 (f7a66f4ec855): Bind for 0.0.0.0:5433 failed: port is already allocated`, ["infra-db-1", 5433]],
      [`${failed} pg (f7a66f4ec855): Bind for [::1]:5433 failed: port is already allocated`, ["pg", 5433]],
      [`${failed} pg (f7a66f4ec855): failed to bind host port for 0.0.0.0:80: permission denied`, undefined],
      ["Port 5433 is already allocated", undefined],
    ];
    for (const [line, denied] of lines) expect(deniedContainer(line), line).toEqual(denied);
  });
});

describe("composedContainer", () => {
  it("finds the containers that Compose says are there", () => {
    const lines: [string, string | undefined][] = [
      // Compose 5.4, without a terminal and with one.
      [" Container infra-db-1 Running ", "infra-db-1"],
      [" ✔ Container my_shop.db-1    Started                               0.3s", "my_shop.db-1"],
      [" Container infra-db-1 Created ", "infra-db-1"],
      [" Container infra-db-1 Recreated ", "infra-db-1"],
      [" Container infra-db-1 Starting ", "infra-db-1"], // all there is to see of one that was stopped, if it fails
      ["[0]  Container infra-db-1  Healthy", "infra-db-1"],
      // Another project's may have this name, or it's the one that has to go.
      [" Container infra-db-1 Creating ", undefined],
      [" Container infra-db-1 Recreate ", undefined],
      [" Container infra-db-1 Stopped ", undefined],
      [" Network infra_default Created ", undefined],
      ['Error response from daemon: Conflict. The container name "/db" is already in use by container "8a169af342c0".', undefined],
      ["Attaching to cache-1, db-1", undefined],
    ];
    for (const [line, name] of lines) expect(composedContainer(line), line).toBe(name);
  });
});

describe("unfinishedContainer", () => {
  it("finds the container that Compose has only begun to create or replace", () => {
    const lines: [string, string | undefined][] = [
      [" Container infra-db-1 Creating ", "infra-db-1"],
      [" ⠋ Container my_shop.db-1    Recreate                              0.3s", "my_shop.db-1"],
      [" Container infra-db-1 Created ", undefined],
      [" Container infra-db-1 Recreated ", undefined],
      [" Container infra-db-1 Error response from daemon: No such image: postgres:99 ", undefined],
      [" Network infra_default Creating ", undefined],
    ];
    for (const [line, name] of lines) expect(unfinishedContainer(line), line).toBe(name);
  });
});

describe("takenPorts", () => {
  it("goes by the words that tools have in common", () => {
    const lines: [string, number[]][] = [
      ["Something is already running on port 3000.", [3000]],
      ["Port 4200 is already in use. Use '--port' to specify a different port.", [4200]],
      ["port 3000 is taken, giving up", [3000]],
      ["bind: address already in use :::8080", [8080]],
      ["wait-for-it.sh: localhost:5432 is available after 0 seconds", []],
      ["Schema server at http://localhost:8080 is ready", []],
      ["Migrations have already been applied", []],
      ["Port 3000 is in use, giving up", [3000]],
      ["LocalStack is already running at http://localhost:4566", [4566]],
      ["port 3000 has already been taken", [3000]],
      ["Bind for 0.0.0.0:5432 failed: port is already allocated", [5432]],
      ["Port 3000 is already being used by another process", [3000]],
      ["Port 3000 is already used", [3000]],
      ["Port 3000 is being used by node (pid 4242)", [3000]],
      ["localhost:3000 is already taken", [3000]],
      ["Queue already exists: http://localhost:4566/000000000000/emails", []],
      ["API address localhost:4000 taken from .env", []],
      ["Port 9090 is used for metrics", []],
      // What a script says that starts something only if it has to.
      ["Database already started on port 5432", []],
      ["Schema at localhost:5432 is already up to date", []],
      ["Migrated localhost:5432, time taken: 1.2 s", []],
      ["Backup of port 5432: snapshot already taken", []],
    ];
    for (const [line, ports] of lines) expect(takenPorts(line), line).toEqual(ports);
  });
});

describe("paths", () => {
  it.each([
    ["/w/shop", "/w/shop/apps/api", "apps/api"],
    ["/w/shop/", "/w/shop/api", "api"],
    ["/w/shop", "/w/shop", ""],
    ["/", "/w", "w"],
    ["/w/shop", "/w/shop-api", undefined],
    ["/w/shop", "/w", undefined],
    // Two different folders there, one and the same on Windows.
    ["/w/shop", "/w/Shop/api", undefined],
    ["C:\\w\\shop", "C:\\w\\shop\\apps\\api", "apps/api"],
    ["C:\\", "C:\\shop", "shop"],
    ["C:\\w\\shop", "c:/W/Shop/Apps", "Apps"],
    ["C:\\w\\shop", "D:\\w\\shop\\api", undefined],
    ["\\\\nas\\w", "\\\\nas\\w\\api", "api"],
  ])("in %s, %s is %s", (folder, path, inside) => expect(pathInside(folder, path)).toBe(inside));

  it.each([
    ["/w/shop", "apps/api", "/w/shop/apps/api"],
    ["/", "api", "/api"],
    ["C:\\w\\shop", "apps/api", "C:\\w\\shop\\apps\\api"],
    ["C:\\", "api", "C:\\api"],
  ])("%s and %s make %s", (folder, inside, path) => expect(joinPath(folder, inside)).toBe(path));

  it.each([
    ["/w/shop", "/w/shop/apps/api", "apps/api"],
    ["/w/shop", "/w/shop/api/", "api"],
    ["/w/shop", "/w/shop", "."],
    ["/w/shop", "/w/shop/", "."],
    ["/w/shop/", "/w/shop", "."],
    ["C:\\w\\shop", "C:\\w\\shop\\apps\\api", "apps/api"],
    ["C:\\w\\shop", "c:/w/shop/", "."],
    // Elsewhere, on another system, or what files have already.
    ["/w/shop", "/w/auth", "/w/auth"],
    ["/w/shop", "C:\\w\\shop\\api", "C:\\w\\shop\\api"],
    ["/w/shop", "apps/api", "apps/api"],
    ["/w/shop", "w/shop/api", "w/shop/api"],
    ["/w/shop", ".", "."],
    // Without a workspace there is nothing to go by.
    ["", "/w/shop", "/w/shop"],
  ])("files in %s call %s %s", (root, path, key) => expect(folderKey(root, path)).toBe(key));

  it.each([
    ["/w/shop", ".", "/w/shop"],
    ["/w/shop/", ".", "/w/shop/"],
    ["C:\\w\\shop", ".", "C:\\w\\shop"],
    ["C:\\w\\shop", "apps/api", "C:\\w\\shop\\apps\\api"],
    ["/w/shop", "/w/auth", "/w/auth"],
  ])("in %s, %s is the folder %s", (root, key, path) => expect(folderAt(root, key)).toBe(path));

  it("knows a folder's name", () => {
    expect(["/w/shop", "/w/shop/", "C:\\w\\shop", "C:\\w\\shop\\", "/"].map(basename)).toEqual(["shop", "shop", "shop", "shop", "/"]);
  });

  it("knows a whole path of either system from a part of one", () => {
    expect(["/w", "C:\\w", "c:/w", "\\\\nas\\w", "\\w"].every(isAbsolute)).toBe(true);
    expect(["w", "./w", "w/c:"].some(isAbsolute)).toBe(false);
  });
});

describe("isWindows", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["Win32", true],
    ["MacIntel", false],
    ["Linux x86_64", false],
    ["X11; Darwin arm64", false],
  ])("on %s is %s", async (platform, expected) => {
    vi.stubGlobal("navigator", { platform });
    vi.resetModules();
    expect((await import("./util")).isWindows).toBe(expected);
  });
});

describe("shortPath", () => {
  it.each([
    ["/Users/ann/shop/api", "~/shop/api"],
    ["/home/ann/shop/api", "~/shop/api"],
    ["/home/ann", "~"],
    ["/srv/shop", "/srv/shop"],
    ["/srv/home/ann/shop", "/srv/home/ann/shop"],
  ])("writes %s as %s", (path, short) => expect(shortPath(path)).toBe(short));
});
