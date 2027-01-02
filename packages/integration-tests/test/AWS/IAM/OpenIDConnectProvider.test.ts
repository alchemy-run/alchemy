import { fileURLToPath } from "node:url";
import * as AWS from "@alchemy.run/aws";
import { OpenIDConnectProvider } from "@alchemy.run/aws/IAM";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as IAM from "@distilled.cloud/aws/iam";
import { adopt } from "alchemy/AdoptPolicy";
import * as Drift from "alchemy/Drift";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schedule from "effect/Schedule";
import { testOidcThumbprintA, testOidcThumbprintB } from "./fixtures.ts";

const oidcIssuerPath = fileURLToPath(new URL("./fixtures/oidc-issuer.ts", import.meta.url));

const { test } = Test.make({ providers: AWS.providers() });

// IAM keeps one provider per issuer URL per account, and the provider ARN is
// derived from the URL. Each test gets its own issuer, per stage, so tests and
// users running the suite never share a physical provider.
const issuerUrl = (stage: string, name: string) =>
  `https://example.com/alchemy-oidc-${name}/${stage}`;

// Ownership tests create a provider outside Alchemy, so the framework's
// scratch-stack teardown cannot always see it. Find it by its issuer URL and
// delete it idempotently, so a pass, a failure, or an interruption never
// orphans it.
const deleteProviderByUrlIfExists = (url: string) =>
  Effect.gen(function* () {
    const { OpenIDConnectProviderList } = yield* IAM.listOpenIDConnectProviders({});
    const suffix = `oidc-provider/${url.replace(/^https?:\/\//, "")}`;
    for (const entry of OpenIDConnectProviderList ?? []) {
      if (entry.Arn?.endsWith(suffix)) {
        yield* IAM.deleteOpenIDConnectProvider({
          OpenIDConnectProviderArn: entry.Arn,
        }).pipe(Effect.catchTag("NoSuchEntityException", () => Effect.void));
      }
    }
  }).pipe(Effect.orDie);

const findProviderArnByUrl = (url: string) =>
  IAM.listOpenIDConnectProviders({}).pipe(
    Effect.map(({ OpenIDConnectProviderList }) => {
      const suffix = `oidc-provider/${url.replace(/^https?:\/\//, "")}`;
      return (OpenIDConnectProviderList ?? [])
        .map((entry) => entry.Arn)
        .find((arn): arn is string => arn != null && arn.endsWith(suffix));
    }),
  );

const readProviderTags = (providerArn: string) =>
  IAM.listOpenIDConnectProviderTags({ OpenIDConnectProviderArn: providerArn }).pipe(
    Effect.map((response) =>
      Object.fromEntries((response.Tags ?? []).map((tag) => [tag.Key, tag.Value])),
    ),
  );

describe(
  "AWS.IAM.OpenIDConnectProvider",
  { tags: ["provider:aws", "provider:aws:iam", "live"] },
  () => {
    test.provider("list enumerates the deployed OpenID Connect provider", (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const listUrl = issuerUrl(stack.stage, "list");
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* OpenIDConnectProvider("ListOidcProvider", {
              url: listUrl,
              clientIDList: ["sts.amazonaws.com"],
              thumbprintList: [testOidcThumbprintA],
              tags: { env: "test" },
            });
          }),
        );

        const provider = yield* Provider.findProvider(OpenIDConnectProvider);
        const all = yield* provider.list();

        expect(
          all.some((p) => p.openIDConnectProviderArn === deployed.openIDConnectProviderArn),
        ).toBe(true);

        const found = all.find(
          (p) => p.openIDConnectProviderArn === deployed.openIDConnectProviderArn,
        );
        expect(found?.url).toBe(listUrl);
        expect(found?.clientIDList ?? []).toContain("sts.amazonaws.com");

        yield* stack.destroy();

        const deleted = yield* IAM.getOpenIDConnectProvider({
          OpenIDConnectProviderArn: deployed.openIDConnectProviderArn,
        }).pipe(Effect.option);
        expect(deleted._tag).toBe("None");
      }),
    );

    // IAM stores an issuer URL without its scheme, returns lists in its own
    // order, and fills in thumbprints that were not declared. `read` must
    // return what `reconcile` saved, or drift reports every provider (#4076).
    test.provider(
      "drift detection reports no drift after a deploy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          // IAM fills in the thumbprints of a provider that declares none from
          // the issuer's discovery document, so that provider's issuer is a
          // function URL serving one. Serve it before IAM reads it.
          const issuerFn = AWS.Lambda.Function("DriftOidcIssuer", { main: oidcIssuerPath });
          const { functionUrl } = yield* stack.deploy(issuerFn);
          yield* HttpClient.get(`${functionUrl}.well-known/openid-configuration`).pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
          );

          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              const issuer = yield* issuerFn;
              const declared = yield* OpenIDConnectProvider("DriftOidcProvider", {
                url: issuerUrl(stack.stage, "drift"),
                clientIDList: ["sts.amazonaws.com", "alchemy-client"],
                thumbprintList: [testOidcThumbprintB, testOidcThumbprintA],
              });
              const managed = yield* OpenIDConnectProvider("DriftOidcManagedThumbprints", {
                url: Output.map(issuer.functionUrl, (url) => url!.replace(/\/$/, "")),
                clientIDList: ["sts.amazonaws.com"],
              });
              return { declared, managed };
            }),
          );
          expect(deployed.declared.url).toBe(issuerUrl(stack.stage, "drift"));

          const drift = yield* Drift.detect({ name: stack.name, stage: stack.stage }).pipe(
            Effect.provide(stack.state),
          );
          const actions = Object.values(drift.resources)
            .filter((r) => r.resourceType === "AWS.IAM.OpenIDConnectProvider")
            .map((r) => [r.logicalId, r.action]);
          expect(actions).toHaveLength(2);
          expect(actions).toEqual(actions.map(([id]) => [id, "unchanged"]));
          // The thumbprints IAM manages for an issuer are saved as `read` returns them.
          expect(deployed.managed.thumbprintList).not.toHaveLength(0);

          yield* stack.destroy();

          for (const provider of [deployed.declared, deployed.managed]) {
            const deleted = yield* IAM.getOpenIDConnectProvider({
              OpenIDConnectProviderArn: provider.openIDConnectProviderArn,
            }).pipe(Effect.option);
            expect(deleted._tag).toBe("None");
          }
        }),
      { timeout: 240_000 },
    );

    test.provider(
      "recovers a half-created provider whose creating-state lost Output-valued props (#736)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const deployProvider = () =>
            stack.deploy(
              Effect.gen(function* () {
                return yield* OpenIDConnectProvider("WedgedOidcProvider", {
                  url: issuerUrl(stack.stage, "wedged"),
                  clientIDList: ["sts.amazonaws.com"],
                  thumbprintList: [testOidcThumbprintA],
                });
              }),
            );

          const created = yield* deployProvider();

          // Rewrite the provider's persisted row into the wedged shape an
          // interrupted deploy leaves behind: `creating`, no attributes, and
          // the Output-valued `url` prop lost in the round-trip.
          const state = yield* yield* State;
          const stage = stack.stage;
          const fqns = yield* state.list({ stack: stack.name, stage });
          const rows = yield* Effect.forEach(fqns, (fqn) =>
            state.get({ stack: stack.name, stage, fqn }).pipe(Effect.map((row) => ({ fqn, row }))),
          );
          const wedged = rows.find(
            (r): r is { fqn: string; row: ResourceState } =>
              isResourceState(r.row) && r.row.resourceType === "AWS.IAM.OpenIDConnectProvider",
          );
          if (!wedged) {
            return yield* Effect.die(
              new Error("no AWS.IAM.OpenIDConnectProvider state row found after deploy"),
            );
          }
          yield* state.set({
            stack: stack.name,
            stage,
            fqn: wedged.fqn,
            value: {
              ...wedged.row,
              status: "creating",
              attr: undefined,
              props: { ...wedged.row.props, url: undefined },
            },
          });

          // Before the fix this crashed in `read` with
          // `TypeError: undefined is not an object (evaluating 'url.replace')`.
          const recovered = yield* deployProvider();
          expect(recovered.openIDConnectProviderArn).toEqual(created.openIDConnectProviderArn);
          expect(recovered.url).toEqual(created.url);

          yield* stack.destroy();

          const deleted = yield* IAM.getOpenIDConnectProvider({
            OpenIDConnectProviderArn: created.openIDConnectProviderArn,
          }).pipe(Effect.option);
          expect(deleted._tag).toBe("None");
        }),
      { timeout: 240_000 },
    );

    // #4807: a provider that already exists for the issuer without
    // `alchemy::*` tags belongs to someone else. Deploying it without
    // `--adopt` must fail with `OwnedBySomeoneElse` and leave its client IDs
    // and tags alone, and destroying the stack must not delete it.
    test.provider(
      "preexisting provider without alchemy tags is not taken over without adopt (#4807)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const foreignUrl = issuerUrl(stack.stage, "foreign");
          // Reclaim a leftover from a previously killed run.
          yield* deleteProviderByUrlIfExists(foreignUrl);

          const foreign = yield* IAM.createOpenIDConnectProvider({
            Url: foreignUrl,
            ClientIDList: ["sts.amazonaws.com", "other-team"],
            ThumbprintList: [testOidcThumbprintA],
            Tags: [{ Key: "owner", Value: "platform" }],
          });
          const foreignArn = foreign.OpenIDConnectProviderArn!;

          const failure = yield* stack
            .deploy(
              Effect.gen(function* () {
                return yield* OpenIDConnectProvider("ForeignOidcProvider", {
                  url: foreignUrl,
                  clientIDList: ["sts.amazonaws.com"],
                  thumbprintList: [testOidcThumbprintA],
                });
              }),
            )
            .pipe(Effect.flip);
          expect(failure).toMatchObject({ _tag: "OwnedBySomeoneElse" });

          const untouched = yield* IAM.getOpenIDConnectProvider({
            OpenIDConnectProviderArn: foreignArn,
          });
          expect([...(untouched.ClientIDList ?? [])].sort()).toEqual([
            "other-team",
            "sts.amazonaws.com",
          ]);
          expect(untouched.ThumbprintList ?? []).toEqual([testOidcThumbprintA]);
          expect(yield* readProviderTags(foreignArn)).toEqual({ owner: "platform" });

          // Removing the failed create must not delete the foreign provider.
          yield* stack.destroy();

          const stillThere = yield* IAM.getOpenIDConnectProvider({
            OpenIDConnectProviderArn: foreignArn,
          }).pipe(Effect.option);
          expect(stillThere._tag).toBe("Some");
          expect(yield* readProviderTags(foreignArn)).toEqual({ owner: "platform" });
        }).pipe(Effect.ensuring(deleteProviderByUrlIfExists(issuerUrl(stack.stage, "foreign")))),
    );

    // #4807: with `adopt(true)` the same preexisting provider is taken over,
    // reconciled to the declared client IDs, and branded with the internal
    // ownership tags, so the stack owns it and `destroy` deletes it.
    test.provider(
      "preexisting provider without alchemy tags is adopted with adopt(true) (#4807)",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const adoptUrl = issuerUrl(stack.stage, "adopt");
          yield* deleteProviderByUrlIfExists(adoptUrl);

          const foreign = yield* IAM.createOpenIDConnectProvider({
            Url: adoptUrl,
            ClientIDList: ["sts.amazonaws.com", "other-team"],
            ThumbprintList: [testOidcThumbprintA],
            Tags: [{ Key: "owner", Value: "platform" }],
          });

          const adopted = yield* stack
            .deploy(
              Effect.gen(function* () {
                return yield* OpenIDConnectProvider("AdoptedOidcProvider", {
                  url: adoptUrl,
                  clientIDList: ["sts.amazonaws.com"],
                  thumbprintList: [testOidcThumbprintA],
                  tags: { env: "test" },
                });
              }),
            )
            .pipe(adopt(true));

          expect(adopted.openIDConnectProviderArn).toBe(foreign.OpenIDConnectProviderArn);

          const observed = yield* IAM.getOpenIDConnectProvider({
            OpenIDConnectProviderArn: adopted.openIDConnectProviderArn,
          });
          expect(observed.ClientIDList ?? []).toEqual(["sts.amazonaws.com"]);

          const tags = yield* readProviderTags(adopted.openIDConnectProviderArn);
          expect(tags["alchemy::stack"]).toBe(stack.name);
          expect(tags["alchemy::stage"]).toBe(stack.stage);
          expect(tags["alchemy::id"]).toBe("AdoptedOidcProvider");
          expect(tags.env).toBe("test");
          expect(tags.owner).toBeUndefined();

          yield* stack.destroy();

          const deleted = yield* IAM.getOpenIDConnectProvider({
            OpenIDConnectProviderArn: adopted.openIDConnectProviderArn,
          }).pipe(Effect.option);
          expect(deleted._tag).toBe("None");
        }).pipe(Effect.ensuring(deleteProviderByUrlIfExists(issuerUrl(stack.stage, "adopt")))),
    );

    // #4807: a provider Alchemy creates carries the internal ownership tags
    // through create and update, next to the user's tags, and `destroy`
    // deletes it.
    test.provider("create and update write the alchemy ownership tags (#4807)", (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const ownedUrl = issuerUrl(stack.stage, "owned");
        yield* deleteProviderByUrlIfExists(ownedUrl);

        const program = (clientIDList: [string, ...string[]], tags: Record<string, string>) =>
          Effect.gen(function* () {
            return yield* OpenIDConnectProvider("OwnedOidcProvider", {
              url: ownedUrl,
              clientIDList,
              thumbprintList: [testOidcThumbprintA],
              tags,
            });
          });

        const created = yield* stack.deploy(program(["sts.amazonaws.com"], { env: "test" }));
        const createdTags = yield* readProviderTags(created.openIDConnectProviderArn);
        expect(createdTags).toMatchObject({
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "OwnedOidcProvider",
          env: "test",
        });
        expect(created.tags).toMatchObject({
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "OwnedOidcProvider",
          env: "test",
        });

        const updated = yield* stack.deploy(
          program(["sts.amazonaws.com", "alchemy-client"], { env: "prod", team: "iam" }),
        );
        expect(updated.openIDConnectProviderArn).toBe(created.openIDConnectProviderArn);

        const observed = yield* IAM.getOpenIDConnectProvider({
          OpenIDConnectProviderArn: updated.openIDConnectProviderArn,
        });
        expect([...(observed.ClientIDList ?? [])].sort()).toEqual([
          "alchemy-client",
          "sts.amazonaws.com",
        ]);

        const updatedTags = yield* readProviderTags(updated.openIDConnectProviderArn);
        expect(updatedTags).toMatchObject({
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "OwnedOidcProvider",
          env: "prod",
          team: "iam",
        });
        expect(updated.tags).toMatchObject({
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "OwnedOidcProvider",
          env: "prod",
          team: "iam",
        });

        yield* stack.destroy();

        expect(yield* findProviderArnByUrl(ownedUrl)).toBeUndefined();
      }).pipe(Effect.ensuring(deleteProviderByUrlIfExists(issuerUrl(stack.stage, "owned")))),
    );
  },
);
