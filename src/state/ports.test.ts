import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { Service } from "../lib/types";
import { composeUp, composeUps, lineOf, portFromCommand, publishedPorts } from "./ports";

vi.mock("../lib/api", () => ({ api: { composeContainers: vi.fn(async () => ({})) } }));

describe("composeUp", () => {
  it("finds which files, project and Docker a command goes by, and the services it names", () => {
    const commands: [string, string[], string[], [string, string][]?][] = [
      ["docker compose up", ["docker", "compose"], []],
      ["docker compose -f base.yml -f dev.yml up -d --scale web=2 web", ["docker", "compose", "-f", "base.yml", "-f", "dev.yml"], ["web"]],
      [`docker compose -f "../My Infra/compose.yml" up`, ["docker", "compose", "-f", "../My Infra/compose.yml"], []],
      ["docker compose --file='../My Infra/up.yml' up 2>&1 | tee up.log", ["docker", "compose", "--file=../My Infra/up.yml"], []],
      ["docker compose --project-directory .. --profile dev up web db", ["docker", "compose", "--project-directory", "..", "--profile", "dev"], ["web", "db"]],
      ["docker --context staging compose up", ["docker", "--context", "staging", "compose"], []],
      ["docker-compose -p shop start db", ["docker-compose", "-p", "shop"], ["db"]],
      [
        "DOCKER_HOST=tcp://10.0.0.5:2375 TAG='a b' docker compose up",
        ["docker", "compose"],
        [],
        [
          ["DOCKER_HOST", "tcp://10.0.0.5:2375"],
          ["TAG", "a b"],
        ],
      ],
      ["COMPOSE_FILE=docker-compose.dev.yml /usr/local/bin/docker compose up", ["docker", "compose"], [], [["COMPOSE_FILE", "docker-compose.dev.yml"]]],
      [`sh -c "docker compose -f dev.yml up web"`, ["docker", "compose", "-f", "dev.yml"], ["web"]],
      ["(docker compose up web)", ["docker", "compose"], ["web"]],
      ["docker compose build && docker compose -p shop up -d && docker compose logs -f", ["docker", "compose", "-p", "shop"], []],
      // By the time the last one runs, the others are up.
      ["docker compose -f db.yml up -d && docker compose -f app.yml up", ["docker", "compose", "-f", "app.yml"], []],
    ];
    for (const [cmd, command, services, env = []] of commands) expect(composeUp(cmd), cmd).toEqual({ command, services, env });
  });

  it("tells when another program runs it, which may have it use another project", () => {
    for (const cmd of ["dotenv -e dev.env -- docker compose up", "op run --env-file=.env -- docker compose up db"]) {
      expect(composeUp(cmd)?.wrapped, cmd).toBe(true);
    }
    for (const cmd of ["TAG='a b' /usr/local/bin/docker compose up", `TAG=1 bash -lc "docker compose up"`, "npm run build && docker compose up"]) {
      expect(composeUp(cmd)?.wrapped, cmd).toBeUndefined();
    }
  });

  it("finds each one in a line", () => {
    const commands: [string, string[][]][] = [
      ["cd infra && docker compose up -d cache && docker compose up -d db", [["cache"], ["db"]]],
      ["docker compose pull && docker compose up -d web && docker compose logs -f", [["web"]]],
      ["docker compose down; docker compose up", [[]]],
      ["docker compose -f db.yml up -d db & docker compose up web", [["db"], ["web"]]],
      ["docker compose up -d web& docker compose logs -f", [["web"]]],
      ["docker compose up web &", [["web"]]],
      // What only waits for the others isn't what a line comes down to.
      ["docker compose up web & wait", [["web"]]],
      ["npm run seed & docker compose up web & wait $!", [["web"]]],
      [`sh -c "docker compose up web & wait"`, [["web"]]],
      ["(docker compose up web & wait)", [["web"]]],
      ["docker compose up web & pause", [["web"]]],
      ["docker compose up web & npm run dev & wait", []],
      ["docker compose up web & wait-on tcp:3000", []],
      ["docker compose up web & ./wait.sh", []],
      ["npm start", []],
    ];
    const found = (cmd: string) => composeUps(cmd).map((up) => up.services);
    for (const [cmd, services] of commands) expect(found(cmd), cmd).toEqual(services);
  });

  it("knows an '&' that doesn't come between commands", () => {
    const commands: [string, string[]][] = [
      ["docker compose up web 2>&1", ["docker", "compose"]],
      ["docker compose up web >&2", ["docker", "compose"]],
      ["docker compose up web &> up.log", ["docker", "compose"]],
      ["docker compose up web &>> up.log", ["docker", "compose"]],
      [`docker compose -f "R&D/dev.yml" up web`, ["docker", "compose", "-f", "R&D/dev.yml"]],
      [`docker compose -f 'my docker/R&D;1|2/dev.yml' up web`, ["docker", "compose", "-f", "my docker/R&D;1|2/dev.yml"]],
      [`sh -c 'docker compose -f "R&D/dev.yml" up web'`, ["docker", "compose", "-f", "R&D/dev.yml"]],
      [`sh -c "make db & docker compose up web"`, ["docker", "compose"]],
      [`docker compose up web 2>&1 & echo "up & away" 2>&1 && docker compose logs`, ["docker", "compose"]],
    ];
    for (const [cmd, command] of commands) expect(composeUps(cmd), cmd).toEqual([{ command, services: ["web"], env: [] }]);
  });

  it("leaves other commands alone", () => {
    for (const cmd of [
      "docker compose run --rm web npm start",
      "docker compose logs up",
      "docker run -p 80:80 compose up",
      "docker start db",
      "docker compose up -d && npm run dev",
      "docker compose up -d & npm run dev",
      "docker compose up -d&npm run dev",
      `sh -c "docker compose up -d & npm run dev"`,
      "npm run compose up",
    ]) {
      expect(composeUp(cmd), cmd).toBeNull();
    }
  });
});

describe("publishedPorts", () => {
  it("are those of a container that a command comes down to", () => {
    expect(publishedPorts("docker run -p 5433:5432 postgres")).toEqual([[5433, 5432]]);
    expect(publishedPorts("npm run build & docker run -p 5433:5432 postgres 2>&1")).toEqual([[5433, 5432]]);
    expect(publishedPorts("docker run -p 5433:5432 postgres & wait")).toEqual([[5433, 5432]]);
    expect(publishedPorts("docker run -d -p 5433:5432 postgres & npm run dev")).toBeNull();
    expect(portFromCommand("docker run -d -p 5433:5432 postgres & npm run dev -- --port 3000")).toBe(3000);
  });
});

describe("lineOf", () => {
  /**
   * Whether nothing else than one "up" can start containers; whether what can had to go well for the last "up" to begin,
   * and for the line to end with code 0; and whether only the last "up" attaches.
   */
  const table = (commands: [string, boolean, boolean, boolean, boolean][]) => {
    for (const [cmd, ...told] of commands) {
      const { others, reached, passed, attaches } = lineOf(cmd);
      expect([!others.length, reached, passed, attaches], cmd).toEqual(told);
    }
  };

  it("finds that only one 'up' can start containers", () => {
    table([
      ["docker compose up", true, true, true, true],
      ["cd infra && docker compose up -d", true, true, true, false],
      ['sh -c "cd infra && docker compose up"', true, true, true, true],
      ["{ cd infra; docker compose up; }", true, true, true, true],
      ["dotenv -- docker compose up", true, true, true, true],
      ["set -a; . ./dev.env; docker compose up", true, true, true, true],
      ["source ../venv/bin/activate && docker compose up", true, true, true, true],
      ["cd infra && docker compose down && docker compose pull && docker compose up", true, true, true, true],
      ["docker network create shop 2> /dev/null || true; docker compose up -d", true, true, true, false],
      ["mkdir -p data && [ -f .env ] || cp .env.example .env; docker compose up", true, true, true, true],
      ["cd infra && docker compose up -d > up.log 2>&1", true, true, true, false],
      ["cd infra && docker compose up -d &> up.log && docker compose logs -f", true, true, true, false],
      ["cd infra && docker compose start", true, true, true, false],
    ]);
  });

  it("knows that what its output is piped through starts nothing, but hides that it failed", () => {
    table([
      ["cd infra && docker compose up 2>&1 | tee up.log", true, true, false, true],
      ["cd infra && docker compose up -d |& sort | grep -v Running", true, true, false, false],
      ['cd infra && docker compose up -d 2>&1 | grep -E "Started|Running"', true, true, false, false],
      ["cd infra && docker compose up -d 2>&1 | awk '{ print; fflush() }' && docker compose logs -f", true, true, false, false],
      [`sh -c 'docker compose up -d 2>&1 | grep -E "Started|Running"'`, true, true, false, false],
      ["cd infra && docker compose up -d 2>&1 | tail -n 1 && ./seed.sh", false, true, false, false],
    ]);
  });

  it("finds what else can, and may have failed unnoticed", () => {
    table([
      ["cd infra && docker compose up -d cache && docker compose up -d db", false, true, true, false],
      ["cd infra && docker compose up -d && cd ../app && docker compose up", false, true, true, true],
      ["cd infra && docker compose up migrate && docker compose up", false, true, true, false],
      ["cd infra && docker compose run --rm migrate && docker compose up", false, true, true, true],
      ["cd infra && docker-compose restart cache && docker-compose up --wait", false, true, true, false],
      ["cd infra && docker compose create && docker compose up", false, true, true, true],
      ["docker start pg && docker compose up", false, true, true, true],
      ["docker start pg && docker compose up 2>&1 | tee up.log", false, true, false, true],
      ["docker run -d -p 5433:5432 postgres && docker compose up -d", false, true, true, false],
      ["make docker && docker compose up", false, true, true, true],
      ["source ./db.sh && docker compose up", false, true, true, true],
      ["cd infra; ./docker/seed.sh && docker compose up", false, true, true, true],
      ["npm run docker:compose:seed && docker compose up", false, true, true, true],
      ["cd infra && docker compose up -d && ./wait.sh && docker compose logs -f", false, true, true, false],
      ["make db; docker compose up", false, false, false, true],
      ["make db | tail -n 1 && docker compose up", false, false, false, true],
      ["make db & docker compose up", false, false, false, true],
      ["docker compose up -d & docker compose logs -f", true, true, false, false],
      ["docker compose up & wait", true, true, false, true],
      ["docker compose up -d; ./seed.sh", false, true, false, false],
      ["cd infra; docker compose up -d; docker compose run --rm migrate", false, true, false, false],
      ["cd infra && docker compose up -d || docker compose up -d --build", false, false, false, false],
    ]);
  });
});

describe("whether Compose can be asked about a command", () => {
  afterEach(() => vi.unstubAllGlobals());

  const service = (command: string) => ({ command, cwd: "shop", env: [] }) as unknown as Service;
  const portsOn = async (platform: string) => {
    vi.stubGlobal("navigator", { platform });
    vi.resetModules();
    vi.mocked(api.composeContainers).mockClear();
    return await import("./ports");
  };

  it.each([
    { platform: "MacIntel", command: "docker compose -f infra/dev.yml up -d", asked: "infra/dev.yml" },
    { platform: "MacIntel", command: "docker compose -f infra\\&more/dev.yml up -d" },
    { platform: "MacIntel", command: "docker compose -f $DIR/dev.yml up -d" },
    // cmd has other signs for what it reads itself.
    { platform: "Win32", command: "docker compose -f infra\\dev.yml up -d", asked: "infra\\dev.yml" },
    { platform: "Win32", command: 'docker compose -f "C:\\My Shop\\dev.yml" up -d', asked: "C:\\My Shop\\dev.yml" },
    { platform: "Win32", command: "copy dev.env infra\\& docker compose -f infra\\dev.yml up -d", asked: "infra\\dev.yml" },
    { platform: "Win32", command: "docker compose -f %DIR%\\dev.yml up -d" },
    { platform: "Win32", command: "docker compose -f infra^&more\\dev.yml up -d" },
  ])("on $platform: $command", async ({ platform, command, asked }) => {
    const { containersOf } = await portsOn(platform);
    const found = await containersOf(service(command));
    if (!asked) return expect(found).toBeNull();
    expect(api.composeContainers).toHaveBeenCalledWith("shop", ["docker", "compose", "-f", asked], [], []);
  });

  it.each([
    ...["cd infra", "CD infra", "Cd /d D:\\infra", "cd/d infra", "cd..", "cd..\\infra", "cd\\infra", "cd/", "chdir infra", "ChDir ..\\infra", "PUSHD infra"],
    ...["set TAG=dev", "SET TAG=dev", 'Set "TAG=dev"', "set/p TAG=<tag.txt", "@set TAG=dev", "(SET TAG=dev)", "if exist x (echo x) else SET TAG=dev"],
    ...["if exist dev.env set TAG=dev", "(IF NOT defined TAG SET TAG=dev)", "if exist infra cd infra", 'if "%TAG%"=="" set/p TAG=<tag.txt'],
    ...["call env.bat", "CALL env", "env.bat", "ENV.CMD dev", ".\\scripts\\env.bat", '"C:\\My Shop\\env.bat" dev', "env.bat 2>&1"],
  ])("cmd may run it elsewhere, or with other variables, after %s", async (before) => {
    const { containersOf } = await portsOn("Win32");
    for (const line of [`${before}&& docker compose up`, `${before} & docker compose up -d`, `cmd /c "${before} && docker compose start"`]) {
      expect(await containersOf(service(line)), line).toBeNull();
    }
    expect(api.composeContainers).not.toHaveBeenCalled();
  });

  it.each([
    "docker compose up",
    "npm ci && docker compose up",
    "cdk synth && docker compose up",
    "npm run set-env && docker compose up",
    "docker compose -f infra\\set.yml up",
    // What runs only after it changes nothing for it.
    "docker compose up -d && wait.bat && docker compose logs -f",
    "docker compose up -d && call wait.cmd & docker compose logs -f",
  ])("cmd runs it as it's written: %s", async (command) => {
    const { containersOf } = await portsOn("Win32");
    expect(await containersOf(service(command))).toEqual({});
  });

  it("only cmd ignores case and runs batch files", async () => {
    const { containersOf } = await portsOn("MacIntel");
    for (const before of ["SET TAG=dev", "chdir infra", "./env.bat"]) expect(await containersOf(service(`${before} && docker compose up`)), before).toEqual({});
  });

  it("nothing that changes the folder or variables of cmd can start containers, but a batch file can", async () => {
    const { lineOf } = await portsOn("Win32");
    const others = (before: string) => lineOf(`${before} && docker compose up`).others.map((part) => part.trim());
    for (const before of ["CD infra", "cd..\\infra", "SET TAG=dev", "pushd infra"]) expect(others(before), before).toEqual([]);
    for (const before of ["call seed.bat", "seed.bat"]) expect(others(before), before).toEqual([before]);
  });
});
