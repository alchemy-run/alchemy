import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:selfserviceprofilecustomtext", "live"];

/** The page's custom text, as Auth0 holds it. */
const textOf = (profileId: string) =>
  auth0
    .getSelfServiceProfileCustomText({ id: profileId, language: "en", page: "get-started" })
    .pipe(Effect.map((text) => ({ ...text })));

/** A profile, and optionally the custom text of its get-started page. */
const app = (text: Record<string, string> | undefined) =>
  Effect.gen(function* () {
    const profile = yield* Auth0.SelfServiceProfile("CustomerSso", {});
    const customText =
      text === undefined
        ? undefined
        : yield* Auth0.SelfServiceProfileCustomText("GetStarted", {
            profileId: profile.profileId,
            language: "en",
            page: "get-started",
            text,
          });
    return { profile, customText };
  });

test.provider(
  "set a profile page's custom text, update it, and restore it when it leaves the stack",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app({ introduction: "Connect ${companyName}" }));
      const { profileId } = first.profile;
      expect(first.customText?.captured).toEqual({});
      expect(yield* textOf(profileId)).toEqual({ introduction: "Connect ${companyName}" });

      // Update in place: the text replaces the page's custom text as a whole.
      yield* stack.deploy(app({ introduction: "Welcome" }));
      expect(yield* textOf(profileId)).toEqual({ introduction: "Welcome" });

      const provider = yield* Provider.findProvider(Auth0.SelfServiceProfileCustomText);
      expect(yield* provider.list()).toEqual([]);

      // Leaving the stack writes the captured text back; the profile stays.
      const third = yield* stack.deploy(app(undefined));
      expect(third.profile.profileId).toEqual(profileId);
      expect(yield* textOf(profileId)).toEqual({});

      // Text and profile destroyed together: the text is restored, then the profile deleted.
      yield* stack.deploy(app({ introduction: "Again" }));
      expect(yield* textOf(profileId)).toEqual({ introduction: "Again" });
      yield* stack.destroy();
      const gone = yield* auth0.getSelfServiceProfile({ id: profileId }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("SelfServiceProfileNotFound", () => Effect.succeed("gone" as const)),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
