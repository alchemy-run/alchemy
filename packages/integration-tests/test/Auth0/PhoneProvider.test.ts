import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:phoneprovider", "live"];

/** The tenant's phone providers. */
const providers = auth0
  .getBrandingPhoneProviders({})
  .pipe(Effect.map(({ providers }) => providers ?? []));

// Twilio-shaped values for an account that doesn't exist (and Twilio's
// magic test number): nothing is ever sent.
/** Whether the provider with this ID is gone. */
const isGone = (id: string) =>
  auth0.getPhoneProvider({ id }).pipe(
    Effect.map(() => false),
    Effect.catchTag("PhoneProviderNotFound", () => Effect.succeed(true)),
  );

const SID = "AC00000000000000000000000000000000";
const OTHER_SID = "AC11111111111111111111111111111111";
const FROM = "+15005550006";

test.provider(
  "create the tenant's phone provider, update it, and delete it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      expect(yield* providers).toEqual([]);

      const first = yield* stack.deploy(
        Auth0.PhoneProvider("Phone", {
          name: "twilio",
          disabled: true,
          configuration: { sid: SID, defaultFrom: FROM, deliveryMethods: ["text"] },
          authToken: Redacted.make("alchemy-test-token-1"),
        }),
      );
      expect(first.created).toBe(true);
      expect(first.name).toEqual("twilio");
      expect(first.channel).toEqual("phone");
      expect(first.disabled).toBe(true);
      expect(first.credentialsHash).toBeDefined();
      expect(JSON.stringify(first)).not.toContain("alchemy-test-token-1");
      const created = yield* auth0.getPhoneProvider({ id: first.providerId });
      expect(created.configuration).toEqual({
        sid: SID,
        default_from: FROM,
        delivery_methods: ["text"],
      });

      // Update in place: another account, voice too, a new token.
      const second = yield* stack.deploy(
        Auth0.PhoneProvider("Phone", {
          name: "twilio",
          disabled: true,
          configuration: { sid: OTHER_SID, defaultFrom: FROM, deliveryMethods: ["text", "voice"] },
          authToken: Redacted.make("alchemy-test-token-2"),
        }),
      );
      expect(second.providerId).toEqual(first.providerId);
      expect(second.credentialsHash).not.toEqual(first.credentialsHash);
      const updated = yield* auth0.getPhoneProvider({ id: first.providerId });
      expect(updated.configuration).toEqual({
        sid: OTHER_SID,
        default_from: FROM,
        delivery_methods: ["text", "voice"],
      });

      const provider = yield* Provider.findProvider(Auth0.PhoneProvider);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* isGone(first.providerId)).toBe(true);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "refuse a provider the stack didn't create, adopt it, and write it back on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      expect(yield* providers).toEqual([]);
      // Someone else's provider, created out of band.
      const foreign = yield* auth0.createPhoneProvider({
        name: "twilio",
        disabled: true,
        configuration: { sid: SID, default_from: FROM, delivery_methods: ["text"] },
        credentials: { auth_token: "foreign-token" },
      });
      const foreignId = foreign.id as string;
      // The provider list lags a create by about a second.
      yield* providers.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("500 millis"),
          until: (list) => list.some((p) => p.id === foreignId),
          times: 10,
        }),
      );

      const program = (allowAdoption: boolean) =>
        Auth0.PhoneProvider("Phone", {
          name: "twilio",
          disabled: true,
          configuration: { sid: OTHER_SID, defaultFrom: FROM, deliveryMethods: ["voice"] },
          authToken: Redacted.make("adopted-token"),
        }).pipe(adopt(allowAdoption));

      const denied = yield* Effect.result(stack.deploy(program(false)));
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) expect(denied.failure).toBeInstanceOf(OwnedBySomeoneElse);
      expect((yield* auth0.getPhoneProvider({ id: foreignId })).configuration).toEqual({
        sid: SID,
        default_from: FROM,
        delivery_methods: ["text"],
      });

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.providerId).toEqual(foreignId);
      expect(adopted.created).toBe(false);
      expect((yield* auth0.getPhoneProvider({ id: foreignId })).configuration).toEqual({
        sid: OTHER_SID,
        default_from: FROM,
        delivery_methods: ["voice"],
      });

      // Destroy writes the foreign provider back instead of deleting it.
      yield* stack.destroy();
      const restored = yield* auth0.getPhoneProvider({ id: foreignId });
      expect(restored.disabled).toBe(true);
      expect(restored.configuration).toEqual({
        sid: SID,
        default_from: FROM,
        delivery_methods: ["text"],
      });

      // The test's own out-of-band provider.
      yield* auth0.deletePhoneProvider({ id: foreignId });
      expect(yield* isGone(foreignId)).toBe(true);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
