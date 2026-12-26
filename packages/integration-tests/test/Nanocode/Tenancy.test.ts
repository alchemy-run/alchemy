import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api } from "@alchemy.run/nanocode";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import { requestWorker } from "../Cloudflare/Utils/WorkerRequest.ts";
import { api, nativeTurn, serving } from "./fixtures/serving.ts";
import { token } from "./fixtures/Tenancy.ts";
import TenancyNone from "./fixtures/TenancyNone.ts";
import TenancyOne from "./fixtures/TenancyOne.ts";
import TenancyTwo from "./fixtures/TenancyTwo.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = (declared: typeof TenancyNone | typeof TenancyOne | typeof TenancyTwo) =>
  Alchemy.Stack(
    "NanocodeTenancy",
    { providers, state: Cloudflare.state() },
    Effect.gen(function* () {
      const model = yield* Cloudflare.Worker("Model", {
        main: new URL("./fixtures/TenancyModel.ts", import.meta.url).href,
        env: { REQUESTS: Cloudflare.DurableObject("Requests", { className: "Requests" }) },
      });
      const { runner } = yield* declared.agent;
      const start = yield* Cloudflare.Worker("Start", {
        main: new URL("./fixtures/TenancyStart.ts", import.meta.url).href,
        env: { START: Cloudflare.WorkerEntrypoint(runner, { entrypoint: "SessionStart" }) },
      });
      return {
        url: runner.url.as<string>(),
        start: start.url.as<string>(),
        model: model.url.as<string>(),
      };
    }),
  );
const deployed = beforeAll(
  Effect.andThen(destroy(stack(TenancyNone)), deploy(stack(TenancyNone))).pipe(
    Effect.tap(({ url, start, model }) => serving(url, start, model)),
  ),
  { timeout: 180_000 },
);
afterAll(destroy(stack(TenancyTwo)));

const at = (base: string, session: string, suffix = "") =>
  base.replace(/\/$/, "") + "/sessions/" + encodeURIComponent(session) + suffix;
const status = (request: HttpClientRequest.HttpClientRequest) =>
  requestWorker(HttpClientRequest.bearerToken(request, token)).pipe(
    Effect.map((response) => response.status),
  );
const start = (base: string, session: string, actor: Record<string, string>) =>
  status(
    HttpClientRequest.post(at(base, session, "/alchemy")).pipe(
      HttpClientRequest.bodyJsonUnsafe({ actor, model: "claude-haiku-5-5" }),
    ),
  );
const answer = (url: string, session: string) =>
  nativeTurn(url, token, session, "claude-haiku-5-5").pipe(
    Effect.map(({ ok }) => (ok as { message?: string } | undefined)?.message),
  );
// The previous revision keeps answering until the next is on every edge host.
const poll = { schedule: Schedule.spaced("3 seconds"), times: 10 };
const settled = (expected: number) => ({ ...poll, until: (seen: number) => seen === expected });

/** `session` is from an older revision: refused everywhere, until it is deleted and started again. */
const refusedUntilRestarted = Effect.fn(function* (
  { url, start: starter }: { url: string; start: string },
  session: string,
  actor: Record<string, string>,
  revision: string,
) {
  expect(
    yield* status(HttpClientRequest.get(at(url, session, "/alchemy?exists=1"))).pipe(
      Effect.repeat(settled(409)),
    ),
  ).toBe(409);
  // A start doesn't hand its transcript to the new identity.
  expect(yield* start(starter, session, actor).pipe(Effect.repeat(settled(409)))).toBe(409);
  expect(
    yield* Api.getTurn({ session, request_id: "one" }).pipe(
      Effect.match({ onFailure: ({ _tag }) => _tag, onSuccess: (turn) => turn.status }),
      Effect.repeat({ ...poll, until: (seen) => seen === "Unauthorized" }),
      api(url, token),
    ),
  ).toBe("Unauthorized");
  const again = Effect.gen(function* () {
    expect(yield* status(HttpClientRequest.delete(at(url, session, "?reuse=1")))).toBeLessThan(300);
    expect(yield* start(starter, session, actor).pipe(Effect.repeat(settled(204)))).toBe(204);
    // The old revision may have taken this start, with only the identity it knew.
    return yield* answer(url, session).pipe(
      Effect.catchTag("Unauthorized", () => Effect.succeed(undefined)),
    );
  });
  expect(
    yield* again.pipe(Effect.repeat({ ...poll, until: (message) => message === revision })),
  ).toBe(revision);
});

const options = {
  timeout: 120_000,
  tags: ["provider:cloudflare", "provider:nanocode", "live"],
} as const;
const owner = { "Tenancy/Owner": "ada" };

describe.sequential("A session older than what its process acts as", () => {
  test(
    "is refused when its process acted as nobody before",
    Effect.gen(function* () {
      const first = yield* deployed;
      expect(yield* answer(first.url, "Tenancy/early")).toBe("one");
      // State can be written before the first turn.
      expect(
        yield* status(
          HttpClientRequest.post(at(first.url, "Tenancy/drafted", "/alchemy")).pipe(
            HttpClientRequest.bodyJsonUnsafe({ op: "put", name: "phase", value: '"draft"' }),
          ),
        ),
      ).toBe(200);
      const second = yield* deploy(stack(TenancyOne));
      // A session nobody ran is not outdated: it was never started.
      expect(
        yield* status(
          HttpClientRequest.get(at(second.url, "Tenancy/new", "/alchemy?exists=1")),
        ).pipe(Effect.repeat(settled(412))),
      ).toBe(412);
      yield* refusedUntilRestarted(second, "Tenancy/early", owner, "one");
      yield* refusedUntilRestarted(second, "Tenancy/drafted", owner, "one");
    }),
    options,
  );

  test(
    "is refused when its process now acts as more",
    Effect.gen(function* () {
      yield* deployed;
      const first = yield* deploy(stack(TenancyOne));
      expect(
        yield* start(first.start, "Tenancy/desk", owner).pipe(Effect.repeat(settled(204))),
      ).toBe(204);
      expect(yield* start(first.start, "Tenancy/desk", { "Tenancy/Owner": "eve" })).toBe(403);
      expect(yield* answer(first.url, "Tenancy/desk")).toBe("one");
      const second = yield* deploy(stack(TenancyTwo));
      const both = { ...owner, "Tenancy/Tenant": "acme" };
      yield* refusedUntilRestarted(second, "Tenancy/desk", both, "two");
    }),
    options,
  );

  test(
    "has a turn from before the deploy stopped, not resumed",
    Effect.gen(function* () {
      const first = yield* Effect.andThen(deployed, deploy(stack(TenancyOne)));
      const session = "Tenancy/held";
      expect(yield* start(first.start, session, owner).pipe(Effect.repeat(settled(204)))).toBe(204);
      const seen = requestWorker(
        HttpClientRequest.get(first.model.replace(/\/$/, "") + "/seen"),
      ).pipe(
        Effect.flatMap((response) => response.json),
        Effect.map((revisions) => revisions as string[]),
      );
      yield* Api.createTurn({
        session,
        provider: "claude",
        model: "claude-haiku-5-5",
        request_id: "one",
        prompt: "never-answer",
        claude_orchestration: "direct",
      }).pipe(
        // A host with the revision of the test before refuses this session.
        Effect.retry({ ...poll, while: ({ _tag }) => _tag === "Unauthorized" }),
        api(first.url, token),
      );
      expect(
        yield* seen.pipe(Effect.repeat({ ...poll, until: (all) => all.includes("one") })),
      ).toContain("one");
      yield* deploy(stack(TenancyTwo));
      // The object's alarm takes the turn up about a minute after its runner was cut off.
      const later = yield* seen.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("5500 millis"),
          times: 10,
          until: (all) => all.includes("two"),
        }),
      );
      expect(later).not.toContain("two");
    }),
    options,
  );
});
