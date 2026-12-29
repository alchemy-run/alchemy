import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:tokenexchangeprofile", "live"];

const handler = new URL("./fixtures/custom-token-exchange.ts", import.meta.url).pathname;

const waitUntilGone = (profileId: string) =>
  auth0.getTokenExchangeProfile({ id: profileId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("TokenExchangeProfileNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** A custom-token-exchange Action, and a profile that runs it. */
const app = (actionLogicalId: string, subjectTokenType: string, name?: string) =>
  Effect.gen(function* () {
    const action = yield* Auth0.Action(actionLogicalId, {
      main: handler,
      trigger: "custom-token-exchange",
    });
    const profile = yield* Auth0.TokenExchangeProfile("LegacySession", {
      name,
      subjectTokenType,
      actionId: action.actionId,
    });
    return { action, profile };
  });

test.provider(
  "create a token exchange profile, update its subject token type, replace its Action, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const urn = (suffix: string) => `urn:alchemy-test:${stack.stage}:${suffix}`.toLowerCase();

      const first = yield* stack.deploy(app("ValidateA", urn("one")));
      const { profileId } = first.profile;
      expect(Auth0.hasPhysicalNameShape(first.profile.name, 50)).toBe(true);
      expect(first.profile.type).toEqual("custom_authentication");
      expect(first.profile.actionId).toEqual(first.action.actionId);

      const fetched = yield* auth0.getTokenExchangeProfile({ id: profileId });
      expect(fetched.name).toEqual(first.profile.name);
      expect(fetched.subject_token_type).toEqual(urn("one"));
      expect(fetched.action_id).toEqual(first.action.actionId);

      // The subject token type updates in place.
      const second = yield* stack.deploy(app("ValidateA", urn("two")));
      expect(second.profile.profileId).toEqual(profileId);
      const refetched = yield* auth0.getTokenExchangeProfile({ id: profileId });
      expect(refetched.subject_token_type).toEqual(urn("two"));

      // Another Action replaces the profile.
      const third = yield* stack.deploy(app("ValidateB", urn("two")));
      expect(third.profile.profileId).not.toEqual(profileId);
      expect(third.profile.actionId).toEqual(third.action.actionId);
      expect(yield* waitUntilGone(profileId)).toEqual("gone");
      const replaced = yield* auth0.getTokenExchangeProfile({ id: third.profile.profileId });
      expect(replaced.action_id).toEqual(third.action.actionId);

      const provider = yield* Provider.findProvider(Auth0.TokenExchangeProfile);
      const listed = yield* provider.list();
      expect(listed.some((profile) => profile.profileId === third.profile.profileId)).toBe(true);
      expect(listed.every((profile) => Auth0.hasPhysicalNameShape(profile.name, 50))).toBe(true);

      // Under an explicit name kept across the change, the replacement must
      // not find the old profile by that name and take it.
      const name = `alchemy-exchange-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(0, 50);
      const named = yield* stack.deploy(app("ValidateB", urn("two"), name));
      expect(named.profile.profileId).toEqual(third.profile.profileId);
      const fourth = yield* stack.deploy(app("ValidateA", urn("three"), name));
      expect(fourth.profile.profileId).not.toEqual(named.profile.profileId);
      expect(yield* waitUntilGone(named.profile.profileId)).toEqual("gone");
      const kept = yield* auth0.getTokenExchangeProfile({ id: fourth.profile.profileId });
      expect(kept.name).toEqual(name);
      expect(kept.action_id).toEqual(fourth.action.actionId);

      yield* stack.destroy();
      expect(yield* waitUntilGone(fourth.profile.profileId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
