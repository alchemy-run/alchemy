import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import AccountBindingsWorker, { Zone } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyAccountBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* AccountBindingsWorker;
    const zone = yield* Zone;
    return {
      url: worker.url.as<string>(),
      storageZoneId: zone.storageZoneId,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
const call = (route: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

// The UTC days the deploy can have written its entries on: today, and
// yesterday when midnight passed between the deploy and the read.
const deployDays = Effect.sync(() => {
  const now = Date.now();
  return [now, now - 24 * 60 * 60 * 1000].map((at) => new Date(at).toISOString().slice(0, 10));
});

const expectTag = (body: Body, tag: string) =>
  expect({ ok: body.ok, tag: body.tag }).toEqual({ ok: false, tag });

describe(
  "Bunny.Account bindings on a Cloudflare Worker",
  { tags: ["provider:bunny", "provider:bunny:account", "provider:cloudflare", "live"] },
  () => {
    describe("ReadAuditLog", () => {
      test(
        "reads the entry a resource of the stack was created with, and pages",
        Effect.gen(function* () {
          const { storageZoneId } = yield* stack;
          const [today = "", yesterday = ""] = yield* deployDays;
          const entriesOn = (date: string) =>
            Effect.map(
              call("/audit-log", { date, resourceId: String(storageZoneId) }),
              (found) => ({
                date,
                found,
              }),
            );
          const has = (day: { found: Body }) => day.found.ok && day.found.result.Logs.length > 0;
          // The day that holds the zone's entry. An entry trails its change
          // by a moment.
          const { date, found } = yield* entriesOn(today).pipe(
            Effect.flatMap((now) =>
              has(now) || !now.found.ok
                ? Effect.succeed(now)
                : Effect.map(entriesOn(yesterday), (before) => (has(before) ? before : now)),
            ),
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (day) => !day.found.ok || has(day),
              times: 10,
            }),
          );
          expectOk(found);
          expect(found.result.Logs).toContainEqual(
            expect.objectContaining({
              Product: "Storage",
              ResourceType: "StorageZone",
              ResourceId: String(storageZoneId),
              Action: "StorageZone Added",
            }),
          );

          // The whole account's day, one entry a page: the deploy wrote several.
          const first = yield* call("/audit-log", { date, limit: "1" });
          expectOk(first);
          expect(first.result.Logs).toHaveLength(1);
          expect(first.result.HasMoreData).toBe(true);
          const second = yield* call("/audit-log", {
            date,
            limit: "1",
            token: first.result.ContinuationToken,
          });
          expectOk(second);
          expect(second.result.Logs).toHaveLength(1);
          // Newest first. Other suites write to the account's log meanwhile,
          // which can shift the same entry onto the next page, so compare
          // the order, not the entries.
          expect(Date.parse(second.result.Logs[0].Timestamp)).toBeLessThanOrEqual(
            Date.parse(first.result.Logs[0].Timestamp),
          );
        }),
        { timeout: 120_000 },
      );

      test(
        "a date that is none fails with BadRequest",
        Effect.gen(function* () {
          expectTag(yield* call("/audit-log", { date: "nonsense" }), "BadRequest");
        }),
        { timeout: 120_000 },
      );

      test(
        "the key reads no resource and no billing data",
        Effect.gen(function* () {
          expectTag(yield* call("/zone/read"), "Forbidden");
          expectTag(yield* call("/billing"), "Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("BunnyBindings", () => {
      // `test.provider` supplies the bunny.net credentials for the key list.
      test.provider(
        "the host's key holds the audit log permission alone and survives a redeploy",
        (_stack) =>
          Effect.gen(function* () {
            // The host's key, by the description `BunnyBindings.Bind` gives it.
            const hostKeys = core.listScopedApiKeys.items({ page: 1, perPage: 1000 }).pipe(
              Stream.filter(
                (key) =>
                  key.Description === "Alchemy: bunny.net access for BunnyAccountBindingsWorker",
              ),
              Stream.runCollect,
              Effect.map((keys) => [...keys]),
            );
            const before = yield* hostKeys;
            // One per stage deployed on the account; this stage's is among them.
            expect(before.length).toBeGreaterThanOrEqual(1);
            for (const key of before) {
              expect(key.Permissions).toEqual(["auditlog.read"]);
              // `AuditLog.Read` is only issued for every resource.
              expect(key.Resources?.auditlog?.map((entry) => entry.Id)).toEqual(["*"]);
            }

            yield* deploy(Stack);

            // An unchanged redeploy issues no new key, and the grant still works.
            const after = yield* hostKeys;
            expect(after.map((key) => key.Id)).toEqual(before.map((key) => key.Id));
            const [date = ""] = yield* deployDays;
            expectOk(yield* call("/audit-log", { date, limit: "1" }));
            expectTag(yield* call("/zone/read"), "Forbidden");
          }),
        { timeout: 300_000 },
      );
    });
  },
);
