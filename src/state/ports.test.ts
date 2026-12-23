import { describe, expect, it } from "vitest";
import { composeUp } from "./ports";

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

  it("leaves other commands alone", () => {
    for (const cmd of [
      "docker compose run --rm web npm start",
      "docker compose logs up",
      "docker run -p 80:80 compose up",
      "docker start db",
      "docker compose up -d && npm run dev",
      "npm run compose up",
    ]) {
      expect(composeUp(cmd), cmd).toBeNull();
    }
  });
});
