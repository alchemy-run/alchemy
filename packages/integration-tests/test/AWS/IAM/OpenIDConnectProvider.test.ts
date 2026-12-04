import { fileURLToPath } from "node:url";
import * as AWS from "@alchemy.run/aws";
import { OpenIDConnectProvider } from "@alchemy.run/aws/IAM";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as IAM from "@distilled.cloud/aws/iam";
import * as Drift from "alchemy/Drift";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schedule from "effect/Schedule";
import { testOidcListUrl, testOidcThumbprintA, testOidcThumbprintB } from "./fixtures.ts";

const oidcIssuerPath = fileURLToPath(new URL("./fixtures/oidc-issuer.ts", import.meta.url));

const { test } = Test.make({ providers: AWS.providers() });

// A distinct issuer URL for the #736 recovery test — the OIDC provider ARN is
// deterministic from the URL, so sharing a URL with another test would make
// two tests provision (and tear down) the same physical provider.
const testOidcWedgedUrl = "https://example.com/alchemy-oidc-wedged";

describe(
  "AWS.IAM.OpenIDConnectProvider",
  { tags: ["provider:aws", "provider:aws:iam", "live"] },
  () => {
    test.provider("list enumerates the deployed OpenID Connect provider", (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* OpenIDConnectProvider("ListOidcProvider", {
              url: testOidcListUrl,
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
        expect(found?.url).toBe(testOidcListUrl);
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
                url: `https://example.com/alchemy-oidc-drift/${stack.stage}`,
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
          expect(deployed.declared.url).toBe(
            `https://example.com/alchemy-oidc-drift/${stack.stage}`,
          );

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
                  url: testOidcWedgedUrl,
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
  },
);
