import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { webhooksGetWebhookEndpoint } from "@distilled.cloud/polar";
import * as Provider from "alchemy/Provider";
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
      expect(Redacted.value(created.secret).length).toBeGreaterThan(10);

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
      expect(Redacted.value(updated.secret)).toEqual(Redacted.value(created.secret));
      const fetched = yield* webhooksGetWebhookEndpoint({ id: created.id });
      expect(fetched.url).toEqual("https://example.com/webhooks/polar-v2");
      expect([...fetched.events]).toEqual(["order.refunded"]);
      expect(fetched.enabled).toEqual(false);

      const provider = yield* Provider.findProvider(Polar.WebhookEndpoint);
      expect((yield* provider.list()).map((endpoint) => endpoint.id)).toContain(created.id);

      yield* stack.destroy();
      expect(yield* isGone(created.id)).toEqual(true);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
