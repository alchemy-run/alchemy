import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import FederatedLiveWorker from "./fixtures/federated-live-worker.ts";
import { WorkerTrust } from "./fixtures/federated-trust.ts";
import FederatedWorker, { NOBODYS_RULE } from "./fixtures/federated-worker.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AnthropicFederationStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* FederatedWorker;
    return {
      url: worker.url.as<string>(),
      workerName: worker.workerName,
      accountId: worker.accountId,
    };
  }),
);

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:anthropic", "provider:cloudflare", "provider:cloudflare:worker", "live"];

// The trust itself (an issuer, a service account, a rule) takes an OAuth
// `org:admin` token to declare, which this suite does not have. What runs
// everywhere is the host's side: it holds no key, mints an identity token,
// and is refused by a rule that does not exist with the typed error.
describe("federated", () => {
  test.provider(
    "gives the Worker an identity token binding and no Anthropic key",
    () =>
      Effect.gen(function* () {
        const { workerName, accountId } = yield* stack;
        const settings = yield* workers.getLegacyScriptAndVersionSettings({
          accountId,
          scriptName: workerName,
        });
        const bindings = (settings.bindings ?? []).map((binding) => ({
          name: binding.name,
          type: binding.type,
        }));
        expect(bindings).toContainEqual({ name: "ALCHEMY_OIDC_Anthropic", type: "oidc_token" });
        const names = bindings.map((binding) => binding.name);
        expect(names).toContain("ALCHEMY_ANTHROPIC_FEDERATION_RULE");
        expect(names).not.toContain("ALCHEMY_ANTHROPIC_API_KEY");
        expect(names).not.toContain("ALCHEMY_ANTHROPIC_ADMIN_API_KEY");
      }),
    { tags, timeout: 120_000 },
  );

  test(
    "exchanges the Worker's own token, and a rule that does not exist refuses it",
    Effect.gen(function* () {
      const { url } = yield* stack;
      // A fresh workers.dev URL answers 404 until it propagates, and a Worker
      // deployed seconds ago can answer 500 before its bindings are live.
      const client = HttpClient.filterStatus(
        yield* HttpClient.HttpClient,
        (status) => status === 200,
      );
      const res = yield* client
        .get(url)
        .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
      expect(res.status).toBe(200);
      const body = (yield* res.json) as { outcome: string; message: string };
      expect(body.outcome).toBe("FederationTokenRefused");
      expect(body.message).toContain(NOBODYS_RULE);
    }),
    { tags, timeout: 120_000 },
  );
});

// Declaring the trust takes an OAuth access token with the `org:admin`
// scope, from a browser sign-in (`ant auth login --admin`).
describe.skipIf(!process.env.ANTHROPIC_TEST_OAUTH)(
  "federated, with a rule that trusts the Worker",
  () => {
    const TrustedStack = Alchemy.Stack(
      "AnthropicFederationTrustedStack",
      { providers, state: Cloudflare.state() },
      Effect.gen(function* () {
        const rule = yield* WorkerTrust;
        const worker = yield* FederatedLiveWorker;
        return {
          url: worker.url.as<string>(),
          workerName: worker.workerName,
          accountId: worker.accountId,
          ruleId: rule.federationRuleId,
        };
      }),
    );
    const locks = {
      exclusive: ["anthropic:standing-workspace", "anthropic:standing-service-account"],
    };
    const trusted = beforeAll(deploy(TrustedStack), locks);
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(TrustedStack), locks);

    test.provider(
      "the Worker calls Claude with a token it exchanged, and holds no key",
      () =>
        Effect.gen(function* () {
          const { url, workerName, accountId } = yield* trusted;
          const settings = yield* workers.getLegacyScriptAndVersionSettings({
            accountId,
            scriptName: workerName,
          });
          const names = (settings.bindings ?? []).map((binding) => binding.name);
          expect(names).toContain("ALCHEMY_OIDC_Anthropic");
          expect(names).not.toContain("ALCHEMY_ANTHROPIC_API_KEY");

          const client = HttpClient.filterStatus(
            yield* HttpClient.HttpClient,
            (status) => status === 200,
          );
          // A rule made seconds ago is not accepted everywhere at once.
          const body = yield* client.get(url).pipe(
            Effect.flatMap((res) => res.json),
            Effect.map((json) => json as { outcome: string; model?: string; message?: string }),
            Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (answer) => answer.outcome !== "FederationTokenRefused",
              times: 10,
            }),
          );
          expect(body.message ?? "").toBe("");
          expect(body.outcome).toBe("answered");
          expect(body.model).toMatch(/^claude-haiku-4-5/);
        }),
      { tags, timeout: 180_000, ...locks },
    );
  },
);
