import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import EuWorker from "./fixtures/eu-worker.ts";
import MixedWorker from "./fixtures/mixed-jurisdiction-worker.ts";
import Worker from "./fixtures/unrestricted-worker.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
});

describe(
  "a model in a plan",
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    test.provider(
      "a model owns every binding it declares, and a policy is listed under its own",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const plan = yield* stack.plan(
            Effect.gen(function* () {
              return { worker: yield* Worker };
            }),
          );
          const terms = plan.resources["DomainCounterWorker"]?.capabilities ?? [];
          const model = terms.find((term) => term.id === "Model:Counters");
          // Its class, its backfill, and each piece's old classes and their retirement.
          expect(model?.resources).toEqual(
            expect.arrayContaining([
              "Counters.Domain",
              "Counters.DomainBackfill",
              "Counters.CounterAggregate",
              "Counters.CounterAggregate.BeforeVersions",
              "Counters.CounterAggregate.Retiring",
              "Counters.StartMirrorPolicy",
              "Counters.StartMirrorPolicy.Retiring",
            ]),
          );
          // Every binding named for the model is the model's.
          const named = (plan.resources["DomainCounterWorker"]?.bindings ?? [])
            .map((binding) => binding.sid)
            .filter((sid) => sid.startsWith("Counters."));
          expect(named.filter((sid) => !model?.resources?.includes(sid))).toEqual([]);
          expect(terms.find((term) => term.id === "Policy:StartMirror")?.host).toBe(
            "Counters.StartMirrorPolicy",
          );
          yield* stack.destroy();
        }),
      { timeout: 180_000 },
    );

    test.provider(
      "a model's migration Workflow is in the model's jurisdiction (#3871)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          /** Each migration Workflow the plan creates, and the jurisdiction it is created in. */
          const migrations = (worker: typeof Worker | typeof EuWorker | typeof MixedWorker) =>
            Effect.map(
              stack.plan(
                Effect.gen(function* () {
                  return { worker: yield* worker };
                }),
              ),
              (plan) =>
                Object.fromEntries(
                  Object.values(plan.resources).flatMap((node) =>
                    node.action === "create" &&
                    node.resource.Type === "Cloudflare.Workflow" &&
                    node.resource.LogicalId.startsWith("AlchemyDomainMigration")
                      ? [[node.resource.LogicalId, node.props.jurisdiction ?? "none"]]
                      : [],
                  ),
                ),
            );
          expect(yield* migrations(Worker)).toEqual({ AlchemyDomainMigration: "none" });
          expect(yield* migrations(EuWorker)).toEqual({ AlchemyDomainMigrationEu: "eu" });
          // One Workflow per jurisdiction: each model's object ids stay in its own.
          expect(yield* migrations(MixedWorker)).toEqual({
            AlchemyDomainMigration: "none",
            AlchemyDomainMigrationEu: "eu",
          });
          yield* stack.destroy();
        }),
      { timeout: 180_000 },
    );

    test.provider(
      "a model's backfill Workflow is in the model's jurisdiction (#3321)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          /** The jurisdiction each backfill Workflow the plan creates is created in. */
          const backfills = (worker: typeof Worker | typeof EuWorker | typeof MixedWorker) =>
            Effect.map(
              stack.plan(
                Effect.gen(function* () {
                  return { worker: yield* worker };
                }),
              ),
              (plan) =>
                Object.fromEntries(
                  Object.values(plan.resources).flatMap((node) =>
                    node.action === "create" &&
                    node.resource.Type === "Cloudflare.Workflow" &&
                    node.resource.LogicalId.includes(".DomainBackfill") &&
                    !node.resource.LogicalId.endsWith("Run")
                      ? [[node.resource.LogicalId, node.props.jurisdiction ?? "none"]]
                      : [],
                  ),
                ),
            );
          expect(yield* backfills(Worker)).toEqual({ "Counters.DomainBackfill": "none" });
          expect(yield* backfills(EuWorker)).toEqual({ "Counters.DomainBackfillEu": "eu" });
          // Each model's backfill follows its own platform's jurisdiction.
          expect(yield* backfills(MixedWorker)).toEqual({
            "Billing.DomainBackfillEu": "eu",
            "Audit.DomainBackfill": "none",
          });
          yield* stack.destroy();
        }),
      { timeout: 180_000 },
    );

    test.provider(
      "a Worker yielded twice still exports its models' classes (#3856)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          // Each `yield*` evaluates the Worker's construction on the same
          // resource, and the bundle exports what the last evaluation declared.
          yield* stack.plan(
            Effect.gen(function* () {
              yield* Worker;
              const worker = yield* Worker;
              expect(Object.keys(worker.Props.exports ?? {})).toEqual(
                expect.arrayContaining([
                  "Counters.Domain",
                  "AlchemyDomainMigration",
                  "Counters.DomainBackfill",
                ]),
              );
              return { worker };
            }),
          );
          yield* stack.destroy();
        }),
      { timeout: 180_000 },
    );

    test.provider(
      "a Worker yielded and bound in another Worker's env still exports its models' classes (#3856)",
      (stack) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-domain-front-" });
          const main = path.join(dir, "front.ts");
          yield* fs.writeFileString(main, `export default { fetch: () => new Response("ok") };\n`);
          yield* stack.destroy();
          // Binding the class, not the yielded instance, evaluates its
          // construction a second time.
          yield* stack.plan(
            Effect.gen(function* () {
              const worker = yield* Worker;
              yield* Cloudflare.Worker("DomainCounterFront", { main, env: { API: Worker } });
              expect(Object.keys(worker.Props.exports ?? {})).toEqual(
                expect.arrayContaining([
                  "Counters.Domain",
                  "AlchemyDomainMigration",
                  "Counters.DomainBackfill",
                ]),
              );
              return { worker };
            }),
          );
          yield* stack.destroy();
        }),
      { timeout: 180_000 },
    );
  },
);
