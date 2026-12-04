import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import LockedSandboxes from "./fixtures/cloudflare-sandboxes.ts";
import { owner, Repo, repository } from "./fixtures/e2b-git.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), GitHub.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "GatewayCloudflareSandboxesStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    yield* Repo;
    const worker = yield* LockedSandboxes;
    return { url: worker.url.as<string>() };
  }),
);

// The first deploy copies the base image into the account's registry.
const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 600_000 });

type Ran = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly token: boolean;
};

/** Run a command in a sandbox of the test's own; retries ride through a fresh workers.dev URL. */
const run = (key: string, command: string, granted: boolean) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.post(`${url}/${key}-${Date.now().toString(36)}`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ command, granted }),
    );
    const response = yield* HttpClient.filterStatusOk(client)
      .execute(request)
      .pipe(
        Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
        // Say what the fixture answered: a bare status hides the cause.
        Effect.catch(() =>
          Effect.flatMap(client.execute(request), (failed) =>
            Effect.flatMap(failed.text, (text) =>
              Effect.die(new Error(`returned ${failed.status}: ${text.slice(0, 2000)}`)),
            ),
          ),
        ),
      );
    return (yield* response.json) as Ran;
  });

const github = `https://github.com/${owner}/${repository}`;

test(
  "a sandbox with no internet reaches a granted repository through its Worker's gateway",
  Effect.gen(function* () {
    // git is given the repository's own URL, and what the binding grants a sandbox.
    const listed = yield* run("granted", `git ls-remote ${github} HEAD`, true);
    expect(listed.stderr).not.toContain("fatal");
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toMatch(/^[0-9a-f]{40}\tHEAD/);
    // What it was given names the gateway, and holds no GitHub token.
    expect(listed.token).toBe(false);
  }),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:containers",
      "provider:cloudflare:worker",
      "provider:github",
      "live",
    ],
    timeout: 300_000,
  },
);

test(
  "a sandbox with no internet reaches nothing but its gateway",
  Effect.gen(function* () {
    // The same repository without the grant is GitHub itself, which never answers.
    const direct = yield* run("direct", `timeout 20 git ls-remote ${github} HEAD`, false);
    expect(direct.exitCode).not.toBe(0);
    expect(direct.stdout).toBe("");
    // Nor does any other host.
    const other = yield* run("other", "wget -q -T 10 -O- https://example.com", false);
    expect(other.exitCode).not.toBe(0);
    expect(other.stdout).toBe("");
  }),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:containers",
      "provider:cloudflare:worker",
      "provider:github",
      "live",
    ],
    timeout: 300_000,
  },
);
