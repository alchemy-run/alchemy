import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as WorkOS from "@alchemy.run/workos";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: WorkOS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.WORKOS_TEST)(
  "WebhookEndpoint",
  { tags: ["provider:workos", "live"] },
  () => {
    test.provider(
      "creates, updates, looks up and deletes a webhook endpoint",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const endpointUrl = `https://example.com/alchemy-test/${stack.stage}/webhook`;
          const provider = yield* Provider.findProvider(WorkOS.WebhookEndpoint);

          const created = yield* stack.deploy(
            WorkOS.WebhookEndpoint("Hook", {
              endpointUrl,
              events: ["user.created"],
            }),
          );
          expect(created.id.startsWith("we_")).toBe(true);
          expect(created.endpointUrl).toBe(endpointUrl);
          expect(Redacted.value(created.secret).length).toBeGreaterThan(0);

          const found = yield* provider.lookup!({ endpointUrl });
          expect(found?.id).toBe(created.id);

          const updated = yield* stack.deploy(
            WorkOS.WebhookEndpoint("Hook", {
              endpointUrl,
              events: ["user.created", "user.updated"],
            }),
          );
          expect(updated.id).toBe(created.id);
          expect([...updated.events].sort()).toEqual(["user.created", "user.updated"]);
          // The signing secret survives an update (state-held, not re-issued).
          expect(Redacted.value(updated.secret)).toBe(Redacted.value(created.secret));

          yield* stack.destroy();

          const gone = yield* provider.lookup!({ endpointUrl });
          expect(gone).toBeUndefined();
        }).pipe(logLevel),
      { tags: ["provider:workos", "provider:workos:webhook-endpoint", "live"], timeout: 120_000 },
    );
  },
);
