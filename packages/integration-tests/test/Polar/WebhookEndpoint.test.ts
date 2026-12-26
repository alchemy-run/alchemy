import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { webhooksGetWebhookEndpoint } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:webhook-endpoint", "live"];

const isGone = (id: string) =>
  webhooksGetWebhookEndpoint({ id }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "create, update, and delete a webhook endpoint",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Polar.WebhookEndpoint("Billing", {
          url: "https://example.com/webhooks/polar",
          events: ["order.paid", "subscription.active"],
        }),
      );
      expect(created.name).toMatch(/^alchemy-/);
      expect(created.format).toEqual("raw");
      expect(created.apiVersion).toEqual("2027-01");
      expect(created.enabled).toEqual(true);
      expect(Redacted.value(created.secret!).length).toBeGreaterThan(10);

      const plan = yield* stack.plan(
        Polar.WebhookEndpoint("Billing", {
          url: "https://example.com/webhooks/polar",
          events: ["order.paid", "subscription.active"],
        }),
      );
      expect(plan.resources.Billing?.action).toEqual("noop");

      const updated = yield* stack.deploy(
        Polar.WebhookEndpoint("Billing", {
          url: "https://example.com/webhooks/polar-v2",
          events: ["order.refunded"],
          enabled: false,
        }),
      );
      expect(updated.id).toEqual(created.id);
      expect(Redacted.value(updated.secret!)).toEqual(Redacted.value(created.secret!));
      const fetched = yield* webhooksGetWebhookEndpoint({ id: created.id });
      expect(fetched.url).toEqual("https://example.com/webhooks/polar-v2");
      expect([...fetched.events]).toEqual(["order.refunded"]);
      expect(fetched.enabled).toEqual(false);

      // An earlier release's update left no secret in state. The next deploy
      // issues a new one, and the plan after it is a noop.
      const last = Polar.WebhookEndpoint("Billing", {
        url: "https://example.com/webhooks/polar-v2",
        events: ["order.refunded"],
        enabled: false,
      });
      const address = { stack: stack.name, stage: stack.stage, fqn: "Billing" };
      yield* Effect.gen(function* () {
        const state = yield* yield* State.State;
        const row = yield* state.get(address);
        if (!State.isResourceState(row)) return expect.fail("Billing has no state record");
        yield* state.set({
          ...address,
          value: { ...row, attr: { ...row.attr, secret: undefined } } as State.ResourceState,
        });
      }).pipe(Effect.provide(stack.state));
      expect((yield* stack.plan(last)).resources.Billing.action).toEqual("update");
      const healed = yield* stack.deploy(last);
      expect(healed.id).toEqual(created.id);
      expect(Redacted.value(healed.secret!).length).toBeGreaterThan(10);
      expect(Redacted.value(healed.secret!)).not.toEqual(Redacted.value(created.secret!));
      expect((yield* stack.plan(last)).resources.Billing.action).toEqual("noop");

      const provider = yield* Provider.findProvider(Polar.WebhookEndpoint);
      expect((yield* provider.list()).map((endpoint) => endpoint.id)).toContain(created.id);

      yield* stack.destroy();
      expect(yield* isGone(created.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
