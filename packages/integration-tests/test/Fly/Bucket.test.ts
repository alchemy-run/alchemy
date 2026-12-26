import * as Fly from "@alchemy.run/fly";
import { assert, expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Fly as FlyGraphQL, GraphQLLive } from "@distilled.cloud/fly-io/GraphQL";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Random } from "alchemy/Random";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { isActionState, isResourceState, State } from "alchemy/State/State";
import { makeSealingCodec, StateEncryption } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { testName } from "../names.ts";
import { expectPresignedRoundTrip } from "../S3Presign.ts";
import BucketApi, { BucketIp, BucketSite, Data, OBJECT_BODY } from "./fixtures/bucket-api.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const addressOf = (stack: Test.ScratchStack, fqn: string) => ({
  stack: stack.name,
  stage: stack.stage,
  fqn,
});

const readRow = Effect.fn(
  function* (stack: Test.ScratchStack, fqn: string) {
    const stateService = yield* State;
    const state = yield* stateService;
    const row = yield* state.get(addressOf(stack, fqn));
    assert(isResourceState(row) && row.attr !== undefined);
    return { state, row, attr: row.attr };
  },
  (effect, stack) => effect.pipe(Effect.provide(stack.state)),
);

const expectRedactedSsoLink = (value: Redacted.Redacted<string> | undefined): string => {
  expect(Redacted.isRedacted(value)).toBe(true);
  assert(Redacted.isRedacted(value));
  const plain = Redacted.value(value);
  expect(plain).toMatch(/^https:\/\//);
  return plain;
};

const expectSealedSsoLink = Effect.fn(function* (
  stack: Test.ScratchStack,
  fqn: string,
  plainSsoLink: string,
) {
  const { row, attr } = yield* readRow(stack, fqn);
  expect(Redacted.isRedacted(attr.ssoLink)).toBe(true);
  assert(Redacted.isRedacted(attr.ssoLink));
  expect(Redacted.value(attr.ssoLink)).toEqual(plainSsoLink);
  const sealed = yield* Effect.gen(function* () {
    const encryption = yield* StateEncryption;
    return yield* makeSealingCodec(encryption).encode(addressOf(stack, fqn), row);
  }).pipe(Effect.provide(passphraseEncryption({ passphrase: Redacted.make("test") })));
  expect(sealed.includes(plainSsoLink)).toBe(false);
  expect(sealed).toContain(attr.addOnId);
});

const writeLegacySsoLink = Effect.fn(function* (
  stack: Test.ScratchStack,
  fqn: string,
  plainSsoLink: string,
) {
  const { state, row, attr } = yield* readRow(stack, fqn);
  yield* state.set({
    ...addressOf(stack, fqn),
    value: { ...row, attr: { ...attr, ssoLink: plainSsoLink } },
  });
  const { attr: written } = yield* readRow(stack, fqn);
  expect(Redacted.isRedacted(written.ssoLink)).toBe(false);
  expect(written.ssoLink === plainSsoLink).toBe(true);
});

const isDeletedAddOn = (row: { name?: string | null; status?: string | null }): boolean =>
  row.status?.toLowerCase() === "deleted" ||
  (row.name != null && /_deleted_[A-Za-z0-9]+$/.test(row.name));

const getTigrisAddOn = (input: { id?: string; name?: string; provider?: string }) =>
  Query.fn(() =>
    FlyGraphQL.addOn(input).pipe(
      Query.map((addOn) => ({
        id: addOn.id,
        name: addOn.name,
        status: addOn.status,
        options: addOn.options,
        metadata: addOn.metadata,
      })),
    ),
  )().pipe(
    Effect.map((row) => (row !== null && !isDeletedAddOn(row) ? row : undefined)),
    Effect.catchTag("FlyNotFound", () => Effect.undefined),
    Effect.provide(GraphQLLive),
  );

const findAddOn = (addOnId: string, name: string) =>
  Effect.gen(function* () {
    if (addOnId.length > 0) {
      const byId = yield* getTigrisAddOn({ id: addOnId });
      if (byId !== undefined) return byId;
    }
    if (name.length > 0) {
      const byName = yield* getTigrisAddOn({ name, provider: "tigris" });
      if (byName !== undefined && (addOnId.length === 0 || byName.id === addOnId)) {
        return byName;
      }
    }
    return undefined;
  });

const waitUntilBucketGone = (addOnId: string, name: string) =>
  findAddOn(addOnId, name).pipe(
    Effect.map((addOn) => (addOn === undefined ? ("gone" as const) : ("found" as const))),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("2 seconds")]),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const waitUntilAppGone = (appName: string) =>
  machines.getApp({ app_name: appName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const listedSecrets = (appName: string) =>
  machines
    .listSecrets({
      app_name: appName,
      show_secrets: false,
    })
    .pipe(
      Effect.map((res) => new Set((res.secrets ?? []).map((secret) => secret.name))),
      Effect.catchTag("NotFound", () => Effect.succeed(new Set<string>())),
    );

// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("Bucket", () => {
  test.provider(
    "create, update, and destroy a tigris bucket",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.Bucket("Data");
          }),
        );
        yield* expectFound(Fly.Bucket.lookup({ name: created.name }), created, {
          // Tigris returns a bucket's keys only from the create call.
          ignore: ["accessKeyId", "secretAccessKey", "endpoint", "region"],
        });

        expect(created.addOnId).toEqual(expect.any(String));
        expect(created.addOnId.length).toBeGreaterThan(0);
        expect(created.name).toEqual(expect.any(String));
        expect(created.name.length).toBeGreaterThan(0);
        expect(created.public).toEqual(false);
        expectRedactedSsoLink(created.ssoLink);

        const fetched = yield* findAddOn(created.addOnId, created.name);
        expect(fetched).toBeDefined();
        expect(fetched?.id).toEqual(created.addOnId);
        expect(fetched?.name).toEqual(created.name);
        expect(fetched?.metadata).toMatchObject({ "alchemy::stack": stack.name });

        const updatedProgram = Effect.gen(function* () {
          return yield* Fly.Bucket("Data", {
            public: true,
          });
        });
        const updated = yield* stack.deploy(updatedProgram);

        expect(updated.addOnId).toEqual(created.addOnId);
        expect(updated.name).toEqual(created.name);
        const plainSsoLink = expectRedactedSsoLink(updated.ssoLink);

        // State written before `ssoLink` was Redacted holds a plain string.
        // The next deploy re-observes the bucket and seals it without replacing.
        const noopPlan = yield* stack.plan(updatedProgram);
        expect(noopPlan.resources["Data"]?.action).toEqual("noop");

        yield* writeLegacySsoLink(stack, "Data", plainSsoLink);
        const upgradePlan = yield* stack.plan(updatedProgram);
        expect(upgradePlan.resources["Data"]?.action).toEqual("update");
        const resealed = yield* stack.deploy(updatedProgram);
        expect(resealed.addOnId).toEqual(created.addOnId);
        expect(resealed.name).toEqual(created.name);
        expectRedactedSsoLink(resealed.ssoLink);
        yield* expectSealedSsoLink(stack, "Data", plainSsoLink);
        const postResealPlan = yield* stack.plan(updatedProgram);
        expect(postResealPlan.resources["Data"]?.action).toEqual("noop");

        const refetched = yield* findAddOn(updated.addOnId, updated.name);
        expect(refetched).toBeDefined();
        expect(refetched?.id).toEqual(created.addOnId);

        const provider = yield* Provider.findProvider(Fly.Bucket);
        const all = yield* provider.list();
        const listed = all.find((row) => row.addOnId === created.addOnId);
        expect(listed).toBeDefined();
        expect(listed?.name).toEqual(created.name);
        expectRedactedSsoLink(listed?.ssoLink);

        yield* stack.destroy();

        const gone = yield* waitUntilBucketGone(created.addOnId, created.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:bucket", "live"], timeout: 120_000 },
  );

  test.provider(
    "replace when the name changes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.Bucket("Data");
          }),
        );

        const nextName = sanitizeReplaceName(created.name);
        expect(nextName).not.toEqual(created.name);
        const replaced = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.Bucket("Data", {
              name: nextName,
            });
          }),
        );

        expect(replaced.name).toEqual(nextName);
        expect(replaced.addOnId).not.toEqual(created.addOnId);

        const oldGone = yield* findAddOn(created.addOnId, created.name);
        expect(oldGone).toBeUndefined();
        const next = yield* findAddOn(replaced.addOnId, replaced.name);
        expect(next).toBeDefined();
        expect(next?.name).toEqual(nextName);
        expect(next?.metadata).toMatchObject({ "alchemy::stack": stack.name });

        const provider = yield* Provider.findProvider(Fly.Bucket);
        const listed = yield* provider.list();
        expect(listed.some((row) => row.addOnId === replaced.addOnId)).toEqual(true);

        yield* stack.destroy();

        const gone = yield* waitUntilBucketGone(replaced.addOnId, replaced.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:bucket", "live"], timeout: 120_000 },
  );

  test.provider(
    "a Service puts, gets and presigns objects on Tigris",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const out = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* BucketSite;
            const bucket = yield* Data;
            const ip = yield* BucketIp;
            const api = yield* BucketApi;
            return { app, bucket, ip, api };
          }),
        );

        expect(out.api.url).toEqual(`https://${out.app.appName}.fly.dev`);

        const names = yield* listedSecrets(out.app.appName).pipe(
          Effect.flatMap((set) =>
            set.has("BUCKET_NAME") && set.has("AWS_ACCESS_KEY_ID")
              ? Effect.succeed(set)
              : Effect.fail(new Error(`missing Tigris secrets: ${[...set].join(",") || "(none)"}`)),
          ),
          Effect.retry({
            schedule: Schedule.spaced("2 seconds"),
            times: 8,
          }),
        );
        expect(names.has("BUCKET_NAME")).toEqual(true);
        expect(names.has("AWS_ACCESS_KEY_ID")).toEqual(true);

        const untilOk = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.retry({
              schedule: Schedule.spaced("4 seconds"),
              times: 10,
            }),
          );

        const put = yield* untilOk(
          HttpClient.get(`${out.api.url}/put`).pipe(
            Effect.flatMap((res) =>
              res.status === 200 ? res.json : Effect.fail(new Error(`api returned ${res.status}`)),
            ),
            Effect.map((value) => value as { ok: boolean }),
          ),
        );
        expect(put.ok).toEqual(true);

        const got = yield* untilOk(
          HttpClient.get(`${out.api.url}/get`).pipe(
            Effect.flatMap((res) =>
              res.status === 200 ? res.json : Effect.fail(new Error(`api returned ${res.status}`)),
            ),
            Effect.map((value) => value as { ok: boolean; text: string }),
          ),
        );
        expect(got.ok).toEqual(true);
        expect(got.text).toEqual(OBJECT_BODY);

        yield* expectPresignedRoundTrip(out.api.url!);

        yield* stack.destroy();

        const bucketGone = yield* waitUntilBucketGone(out.bucket.addOnId, out.bucket.name);
        expect(bucketGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(out.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:bucket",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "provider:fly:service",
        "live",
      ],
      // Deploys a Fly Service (image build + push + machine health checks)
      // and a Tigris bucket, then destroys both: measured 336–380s.
      timeout: 600_000,
    },
  );

  test.provider(
    "keeps orgSlug stable, propagates create and update errors, and diffs resolved name changes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const orgSlug = yield* Fly.resolveOrgSlug();
        const org = yield* Query.fn(() =>
          FlyGraphQL.organization({ slug: orgSlug }).pipe(
            Query.map((row) => ({ slug: row.slug, rawSlug: row.rawSlug })),
          ),
        )().pipe(Effect.provide(GraphQLLive));
        const aliasSlug = org?.slug ?? orgSlug;

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Fly.Bucket("OrgStable");
          }),
        );

        yield* Effect.gen(function* () {
          expect(created.orgSlug).toEqual(orgSlug);

          const omitToAliasPlan = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Bucket("OrgStable", { orgSlug: aliasSlug });
            }),
          );
          expect(omitToAliasPlan.resources.OrgStable?.action).not.toEqual("replace");

          const pinnedAlias = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* Fly.Bucket("OrgStable", { orgSlug: aliasSlug });
            }),
          );
          expect(pinnedAlias.addOnId).toEqual(created.addOnId);

          const sameOrgPlan = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Bucket("OrgStable", { orgSlug: aliasSlug });
            }),
          );
          expect(sameOrgPlan.resources.OrgStable?.action).toEqual("noop");

          const aliasToRawPlan = yield* stack.plan(
            Effect.gen(function* () {
              return yield* Fly.Bucket("OrgStable", { orgSlug });
            }),
          );
          expect(aliasToRawPlan.resources.OrgStable?.action).not.toEqual("replace");

          const unresolvedSiblingPlan = yield* stack.plan(
            Effect.gen(function* () {
              const seed = yield* Random("Seed", { bytes: 8 });
              return yield* Fly.Bucket("OrgStable", {
                name: sanitizeReplaceName(created.name),
                orgSlug,
                domainName: Output.map(seed.text, (text) => `${Redacted.value(text)}.example.com`),
              });
            }),
          );
          expect(unresolvedSiblingPlan.resources.OrgStable?.action).toEqual("replace");

          const unresolvedNamePlan = yield* stack.plan(
            Effect.gen(function* () {
              const seed = yield* Random("NameSeed", { bytes: 4 });
              return yield* Fly.Bucket("OrgStable", {
                name: Output.map(seed.text, (text) => sanitizeReplaceName(Redacted.value(text))),
                orgSlug,
              });
            }),
          );
          // An unresolved name is unknown, not changed: the bucket stays.
          expect(unresolvedNamePlan.resources.OrgStable?.action).not.toEqual("replace");

          const unresolvedOrgPlan = yield* stack.plan(
            Effect.gen(function* () {
              const seed = yield* Random("OrgSeed", { bytes: 4 });
              return yield* Fly.Bucket("OrgStable", {
                orgSlug: Output.map(seed.text, (text) => Redacted.value(text)),
              });
            }),
          );
          expect(unresolvedOrgPlan.resources.OrgStable?.action).not.toEqual("replace");

          const pinnedMissingOrgPlan = yield* stack
            .plan(
              Effect.gen(function* () {
                return yield* Fly.Bucket("OrgStable", {
                  name: created.name,
                  orgSlug: testName("missing-org"),
                });
              }),
            )
            .pipe(Effect.result);
          expect(Result.isFailure(pinnedMissingOrgPlan)).toEqual(true);
          if (Result.isFailure(pinnedMissingOrgPlan)) {
            expect(pinnedMissingOrgPlan.failure).toMatchObject({ _tag: "Fly.BucketOrgMissing" });
          }

          const invalidUpdate = yield* stack
            .deploy(
              Effect.gen(function* () {
                return yield* Fly.Bucket("OrgStable", {
                  orgSlug,
                  domainName: "not a valid domain!!!",
                });
              }),
            )
            .pipe(Effect.result);
          expect(Result.isFailure(invalidUpdate)).toEqual(true);
          if (Result.isFailure(invalidUpdate)) {
            expect(invalidUpdate.failure).toMatchObject({ _tag: "FlyUnprocessable" });
          }

          const badDomainName = testName("fly-bkt-bad");
          const invalidCreate = yield* stack
            .deploy(
              Effect.gen(function* () {
                const kept = yield* Fly.Bucket("OrgStable", { orgSlug });
                const bad = yield* Fly.Bucket("InvalidCreate", {
                  name: badDomainName,
                  orgSlug,
                  domainName: "not a valid domain!!!",
                });
                return { kept, bad };
              }),
            )
            .pipe(Effect.result);
          expect(Result.isFailure(invalidCreate)).toEqual(true);
          if (Result.isFailure(invalidCreate)) {
            expect(invalidCreate.failure).toMatchObject({ _tag: "FlyUnprocessable" });
          }
          expect(yield* findAddOn("", badDomainName)).toBeUndefined();

          const missingOrg = yield* stack
            .deploy(
              Effect.gen(function* () {
                const kept = yield* Fly.Bucket("OrgStable", { orgSlug });
                const missing = yield* Fly.Bucket("MissingOrg", {
                  orgSlug: testName("missing-org"),
                });
                return { kept, missing };
              }),
            )
            .pipe(Effect.result);
          expect(Result.isFailure(missingOrg)).toEqual(true);
          if (Result.isFailure(missingOrg)) {
            expect(missingOrg.failure).toMatchObject({ _tag: "Fly.BucketOrgMissing" });
          }
        }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)));

        const gone = yield* waitUntilBucketGone(created.addOnId, created.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:bucket", "live"], timeout: 120_000 },
  );

  test.provider(
    "refuses to resume an interrupted create without credentials and destroys the bucket",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = Effect.gen(function* () {
          return yield* Fly.Bucket("Recovered");
        });
        const created = yield* stack.deploy(program);
        expect(created.accessKeyId).toBeDefined();

        // Reproduce a crash after the bucket was created and stamped but before
        // state committed the one-time S3 credentials.
        yield* Effect.gen(function* () {
          const state = yield* yield* State;
          const address = { stack: stack.name, stage: stack.stage, fqn: "Recovered" };
          const stored = yield* state.get(address);
          if (!stored || isActionState(stored) || stored.status !== "created") {
            return yield* Effect.die(new Error("Expected a created bucket row"));
          }
          const { attr: _attr, ...creating } = stored;
          yield* state.set({ ...address, value: { ...creating, status: "creating" } });
        }).pipe(Effect.provide(stack.state));

        const resumed = yield* stack.deploy(program).pipe(Effect.result);
        expect(Result.isFailure(resumed)).toEqual(true);
        if (Result.isFailure(resumed)) {
          expect(resumed.failure).toMatchObject({ _tag: "Fly.TigrisCredentialsMissing" });
        }

        yield* stack.destroy();
        const gone = yield* waitUntilBucketGone(created.addOnId, created.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:bucket", "live"], timeout: 120_000 },
  );

  const sanitizeReplaceName = (name: string): string => {
    const clipped = name.length >= 30 ? name.slice(0, 29) : name;
    const suffix = name.endsWith("x") ? "y" : "x";
    return `${clipped}${suffix}`.replace(/[^a-z0-9-]/g, "-").slice(0, 63);
  };
});
