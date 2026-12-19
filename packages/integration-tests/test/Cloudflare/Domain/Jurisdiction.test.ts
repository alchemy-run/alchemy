import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as workflows from "@distilled.cloud/cloudflare/workflows";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { call, roundTrip, waitForPlatform } from "./fixtures/counter-client.ts";
import EuWorker from "./fixtures/eu-worker.ts";
import UnrestrictedWorker from "./fixtures/unrestricted-worker.ts";

/** `c-1`'s state, read until it holds `total` (bounded). */
const stateOf = (url: string, total: number) =>
  call(`${url}/state/c-1`).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (state) => (state as { total?: number }).total === total,
      times: 15,
    }),
  );

/**
 * The jurisdiction of each of the Worker's Domain Workflows, by binding,
 * read until the upload that the last deploy made answers (bounded).
 */
const workflowJurisdictions = (scriptName: string, expected: Record<string, string>) =>
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const settings = yield* workers.getLegacyScriptAndVersionSettings({ accountId, scriptName });
    const found: Record<string, string> = {};
    for (const binding of settings.bindings ?? [])
      if (binding.type === "workflow" && binding.name.startsWith("Counters.")) {
        const workflow = yield* workflows.getWorkflow({
          accountId,
          workflowName: (binding as { readonly workflowName: string }).workflowName,
        });
        found[binding.name] = workflow.jurisdiction ?? "none";
      }
    return found;
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (found) => JSON.stringify(found) === JSON.stringify(expected),
      times: 15,
    }),
  );

const { test } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

/**
 * `DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" })` keeps the
 * model's objects in the EU namespace: switching the same Worker to the
 * unrestricted platform finds none of them, and switching back finds them
 * where they were left.
 */
test.provider(
  "a Domain model's Durable Objects live in its jurisdiction",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (worker: typeof EuWorker | typeof UnrestrictedWorker) =>
        stack.deploy(
          Effect.gen(function* () {
            return { worker: yield* worker };
          }),
        );

      const { worker } = yield* deploy(EuWorker);
      const url = worker.url!;
      const scriptName = worker.workerName;
      yield* waitForPlatform(url, "eu");
      yield* roundTrip(url);
      // Its backfill Workflow is in the jurisdiction too (#3321).
      expect(yield* workflowJurisdictions(scriptName, { "Counters.DomainBackfill": "eu" })).toEqual(
        { "Counters.DomainBackfill": "eu" },
      );

      yield* deploy(UnrestrictedWorker);
      yield* waitForPlatform(url, "unrestricted");
      // Until every isolate runs the new code, a read can still reach the other jurisdiction.
      expect(yield* stateOf(url, 0)).toEqual({ total: 0 });
      // Cloudflare fixes a Workflow's jurisdiction: the deploy replaced the backfill
      // Workflow under a new name. Switching back replaces it again, and its run
      // completes on a Workflow no deploy deleted moments before.
      expect(
        yield* workflowJurisdictions(scriptName, { "Counters.DomainBackfill": "none" }),
      ).toEqual({ "Counters.DomainBackfill": "none" });

      yield* deploy(EuWorker);
      yield* waitForPlatform(url, "eu");
      expect(yield* stateOf(url, 4)).toEqual({ total: 4 });

      yield* stack.destroy();
    }).pipe(logLevel),
  { timeout: 420_000, tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
);
