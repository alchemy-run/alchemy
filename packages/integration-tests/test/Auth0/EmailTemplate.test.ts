import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:emailtemplate", "live"];

/**
 * The welcome email's template as Auth0 holds it, or `undefined` when it
 * was never configured. Auth0 has no API to delete a template, so the test
 * uses one the tenant already holds and checks it is written back exactly.
 */
const welcome = auth0.getEmailTemplate({ templateName: "welcome_email" }).pipe(
  Effect.map((template) => ({ ...template })),
  Effect.catchTag("EmailTemplateNotFound", () => Effect.succeed(undefined)),
);

test.provider(
  "customize the welcome email, update it, and restore the captured template on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* welcome;

      const first = yield* stack.deploy(
        Auth0.EmailTemplate("Welcome", {
          template: "welcome_email",
          subject: "Welcome to Alchemy",
          body: "<p>Hello {{ user.email }}, welcome!</p>",
          enabled: false,
        }),
      );
      expect(first.template).toEqual("welcome_email");
      expect(first.subject).toEqual("Welcome to Alchemy");
      expect(first.syntax).toEqual("liquid");
      expect(first.from).toEqual("");
      expect(first.captured).toEqual(
        before === undefined
          ? null
          : Object.fromEntries(
              Object.entries(before).filter(
                ([key, value]) => key !== "template" && value !== null && value !== undefined,
              ),
            ),
      );
      const set = yield* welcome;
      expect(set?.subject).toEqual("Welcome to Alchemy");
      expect(set?.body).toEqual("<p>Hello {{ user.email }}, welcome!</p>");
      expect(set?.enabled).toBe(false);

      // Update in place: new subject and link lifetime, enabled.
      const second = yield* stack.deploy(
        Auth0.EmailTemplate("Welcome", {
          template: "welcome_email",
          subject: "Welcome aboard",
          body: "<p>Hello {{ user.email }}, welcome aboard!</p>",
          urlLifetimeInSeconds: 7_200,
          enabled: true,
        }),
      );
      expect(second.subject).toEqual("Welcome aboard");
      expect(second.urlLifetimeInSeconds).toEqual(7_200);
      const updated = yield* welcome;
      expect(updated?.subject).toEqual("Welcome aboard");
      expect(updated?.body).toEqual("<p>Hello {{ user.email }}, welcome aboard!</p>");
      expect(updated?.urlLifetimeInSeconds).toEqual(7_200);
      expect(updated?.enabled).toBe(true);

      const provider = yield* Provider.findProvider(Auth0.EmailTemplate);
      expect(yield* provider.list()).toEqual([]);

      // Destroy writes the captured template back (or disables one the
      // tenant didn't have).
      yield* stack.destroy();
      const after = yield* welcome;
      if (before === undefined) {
        expect(after?.enabled).toBe(false);
      } else {
        expect(after).toEqual(before);
      }
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
