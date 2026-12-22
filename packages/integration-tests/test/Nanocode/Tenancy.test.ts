import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api } from "@alchemy.run/nanocode";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import { requestWorker } from "../Cloudflare/Utils/WorkerRequest.ts";
import { api, nativeTurn, serving } from "./fixtures/serving.ts";
import { token } from "./fixtures/Tenancy.ts";
import TenancyOne from "./fixtures/TenancyOne.ts";
import TenancyTwo from "./fixtures/TenancyTwo.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = (declared: typeof TenancyOne | typeof TenancyTwo) =>
  Alchemy.Stack(
    "NanocodeTenancy",
    { providers, state: Cloudflare.state() },
    Effect.gen(function* () {
      yield* Cloudflare.Worker("Model", {
        main: new URL("./fixtures/ModelWorker.ts", import.meta.url).href,
        workersDev: false,
      });
      const { runner } = yield* declared.agent;
      const start = yield* Cloudflare.Worker("Start", {
        main: new URL("./fixtures/TenancyStart.ts", import.meta.url).href,
        env: { START: Cloudflare.WorkerEntrypoint(runner, { entrypoint: "SessionStart" }) },
      });
      return { url: runner.url.as<string>(), start: start.url.as<string>() };
    }),
  );
const deployed = beforeAll(
  Effect.andThen(destroy(stack(TenancyOne)), deploy(stack(TenancyOne))).pipe(
    Effect.tap(({ url, start }) => serving(url, start)),
  ),
  { timeout: 180_000 },
);
afterAll(destroy(stack(TenancyTwo)));

const path = "/sessions/" + encodeURIComponent("Tenancy/desk");
const at = (base: string, suffix = "") => base.replace(/\/$/, "") + path + suffix;
const status = (request: HttpClientRequest.HttpClientRequest) =>
  requestWorker(HttpClientRequest.bearerToken(request, token)).pipe(
    Effect.map((response) => response.status),
  );
const start = (base: string, actor: Record<string, string>) =>
  status(
    HttpClientRequest.post(at(base, "/alchemy")).pipe(
      HttpClientRequest.bodyJsonUnsafe({ actor, model: "claude-haiku-5-5" }),
    ),
  );
const answer = (url: string) =>
  nativeTurn(url, token, "Tenancy/desk", "claude-haiku-5-5").pipe(
    Effect.map(({ ok }) => (ok as { message?: string } | undefined)?.message),
  );

test(
  "a session started before its process acts as more is refused until it is started again",
  Effect.gen(function* () {
    const first = yield* deployed;
    const owner = { "Tenancy/Owner": "ada" };
    const both = { ...owner, "Tenancy/Tenant": "acme" };
    expect(yield* start(first.start, owner)).toBe(204);
    expect(yield* answer(first.url)).toBe("one");

    const second = yield* deploy(stack(TenancyTwo));
    // The first revision keeps answering until the second is on every edge host.
    const poll = { schedule: Schedule.spaced("2 seconds"), times: 10 };
    const settled = (expected: number) => ({
      ...poll,
      until: (seen: number) => seen === expected,
    });
    expect(
      yield* status(HttpClientRequest.get(at(second.url, "/alchemy?exists=1"))).pipe(
        Effect.repeat(settled(412)),
      ),
    ).toBe(412);
    // A start as someone else is refused, and changes nothing.
    expect(yield* start(second.start, both).pipe(Effect.repeat(settled(403)))).toBe(403);
    expect(
      yield* Api.getTurn({ session: "Tenancy/desk", request_id: "one" }).pipe(
        Effect.match({ onFailure: ({ _tag }) => _tag, onSuccess: (turn) => turn.status }),
        Effect.repeat({ ...poll, until: (seen) => seen === "Unauthorized" }),
        api(second.url, token),
      ),
    ).toBe("Unauthorized");
    // Its name is not lost: it can be deleted and started as both.
    const again = Effect.gen(function* () {
      expect(yield* status(HttpClientRequest.delete(at(second.url, "?reuse=1")))).toBeLessThan(300);
      expect(yield* start(second.start, both)).toBe(204);
      return yield* answer(second.url);
    });
    expect(
      yield* again.pipe(
        Effect.repeat({ ...poll, times: 3, until: (message) => message === "two" }),
      ),
    ).toBe("two");
  }),
  { timeout: 120_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
