import { expect } from "bun:test";
import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: DaytonaV2.providers(),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const { executeWhenReady } = Test;

/** Posts `code` once: each call creates (and deletes) a job sandbox, so it is never retried. */
const run = (url: string, code: string) =>
  Effect.gen(function* () {
    // Only the wait for the fresh preview URL is retried.
    const index = yield* executeWhenReady(HttpClientRequest.get(url), { times: 8 });
    expect(index.status).toBe(200);
    const res = yield* HttpClient.execute(
      HttpClientRequest.post(`${url}/run`).pipe(HttpClientRequest.bodyText(code)),
    );
    if (res.status !== 200) return { status: res.status };
    const body = (yield* res.json) as { exitCode: number; stdout: string; stderr: string };
    return { status: res.status, ...body };
  });

test(
  "runs the posted code in a job sandbox and returns its output",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const ok = yield* run(url, "import sys; print(sys.version_info[:2])");
    expect(ok).toMatchObject({ status: 200, exitCode: 0, stdout: "(3, 12)\n" });

    const failed = yield* run(url, "raise SystemExit('boom')");
    expect(failed).toMatchObject({ status: 200, exitCode: 1 });
    expect((failed as { stderr: string }).stderr).toContain("boom");
  }),
  { timeout: 300_000 },
);

test(
  "job sandboxes are offline and killed on their timeout",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const offline = yield* run(
      url,
      "import urllib.request; urllib.request.urlopen('https://example.com', timeout=5)",
    );
    expect(offline).toMatchObject({ status: 200 });
    expect((offline as { exitCode: number }).exitCode).not.toBe(0);

    const slow = yield* run(url, "import time; time.sleep(60)");
    expect(slow).toEqual({ status: 408 });
  }),
  { timeout: 300_000 },
);
