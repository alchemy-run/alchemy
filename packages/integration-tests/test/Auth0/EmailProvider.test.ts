import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:emailprovider", "live"];

/** The tenant's provider (no secrets), or `undefined` when it has none. */
const tenantProvider = auth0
  .getProvider({
    fields: "name,enabled,default_from_address,credentials,settings",
    include_fields: true,
  })
  .pipe(
    Effect.map((provider) => ({ ...provider })),
    Effect.catchTag("EmailProviderNotConfigured", () => Effect.succeed(undefined)),
  );

// A syntactically valid SMTP server that doesn't exist: nothing is ever sent.
const smtp = (pass: string, user = "alchemy"): Auth0.EmailProviderCredentials => ({
  smtpHost: "smtp.alchemy-test.invalid",
  smtpPort: 587,
  smtpUser: user,
  smtpPass: Redacted.make(pass),
});

test.provider(
  "create the tenant's email provider, update it, and delete it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      expect(yield* tenantProvider).toBeUndefined();

      const first = yield* stack.deploy(
        Auth0.EmailProvider("Email", {
          name: "smtp",
          enabled: false,
          defaultFromAddress: "no-reply@alchemy-test.invalid",
          credentials: smtp("first-password"),
        }),
      );
      expect(first.created).toBe(true);
      expect(first.name).toEqual("smtp");
      expect(first.enabled).toBe(false);
      expect(first.credentials).toEqual({
        smtp_host: "smtp.alchemy-test.invalid",
        smtp_port: 587,
        smtp_user: "alchemy",
      });
      expect(first.credentialsHash).toBeDefined();
      // The password is never stored, only its hash.
      expect(JSON.stringify(first)).not.toContain("first-password");
      const created = yield* tenantProvider;
      expect(created?.name).toEqual("smtp");
      expect(created?.enabled).toBe(false);
      expect(created?.default_from_address).toEqual("no-reply@alchemy-test.invalid");

      // Rotate the password, change the user and add a header setting.
      const second = yield* stack.deploy(
        Auth0.EmailProvider("Email", {
          name: "smtp",
          enabled: false,
          defaultFromAddress: "auth@alchemy-test.invalid",
          credentials: smtp("second-password", "alchemy2"),
          settings: { headers: { "X-SES-Configuration-Set": "alchemy-test" } },
        }),
      );
      expect(second.created).toBe(true);
      expect(second.credentialsHash).not.toEqual(first.credentialsHash);
      const updated = yield* tenantProvider;
      expect(updated?.default_from_address).toEqual("auth@alchemy-test.invalid");
      expect(updated?.credentials).toEqual({
        smtp_host: "smtp.alchemy-test.invalid",
        smtp_port: 587,
        smtp_user: "alchemy2",
      });
      expect(updated?.settings).toEqual({
        headers: { "X-SES-Configuration-Set": "alchemy-test" },
      });

      // Switch the service in place.
      const third = yield* stack.deploy(
        Auth0.EmailProvider("Email", {
          name: "sendgrid",
          enabled: false,
          defaultFromAddress: "auth@alchemy-test.invalid",
          credentials: { apiKey: Redacted.make("SG.alchemy-test-not-a-key") },
        }),
      );
      expect(third.name).toEqual("sendgrid");
      expect((yield* tenantProvider)?.name).toEqual("sendgrid");

      // Redeploying unchanged props sends nothing.
      const plan = yield* stack.plan(
        Auth0.EmailProvider("Email", {
          name: "sendgrid",
          enabled: false,
          defaultFromAddress: "auth@alchemy-test.invalid",
          credentials: { apiKey: Redacted.make("SG.alchemy-test-not-a-key") },
        }),
      );
      expect(plan.resources.Email?.action).toEqual("noop");

      const provider = yield* Provider.findProvider(Auth0.EmailProvider);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* tenantProvider).toBeUndefined();
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);

test.provider(
  "refuse a provider the stack didn't create, adopt it, and write it back on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      expect(yield* tenantProvider).toBeUndefined();
      // Someone else's provider, created out of band.
      yield* auth0.postProvider({
        name: "smtp",
        enabled: false,
        default_from_address: "foreign@alchemy-test.invalid",
        credentials: {
          smtp_host: "smtp.alchemy-test.invalid",
          smtp_port: 587,
          smtp_user: "foreign",
          smtp_pass: "foreign-password",
        },
      });

      const program = (allowAdoption: boolean) =>
        Auth0.EmailProvider("Email", {
          name: "smtp",
          enabled: false,
          defaultFromAddress: "adopted@alchemy-test.invalid",
          credentials: smtp("adopted-password", "foreign"),
          settings: { headers: { "X-SES-Configuration-Set": "alchemy-test" } },
        }).pipe(adopt(allowAdoption));

      const denied = yield* Effect.result(stack.deploy(program(false)));
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) expect(denied.failure).toBeInstanceOf(OwnedBySomeoneElse);
      expect((yield* tenantProvider)?.default_from_address).toEqual("foreign@alchemy-test.invalid");

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.created).toBe(false);
      const changed = yield* tenantProvider;
      expect(changed?.default_from_address).toEqual("adopted@alchemy-test.invalid");
      expect(changed?.settings).toEqual({
        headers: { "X-SES-Configuration-Set": "alchemy-test" },
      });

      // Destroy writes the foreign provider back instead of deleting it.
      yield* stack.destroy();
      const restored = yield* tenantProvider;
      expect(restored?.name).toEqual("smtp");
      expect(restored?.enabled).toBe(false);
      expect(restored?.default_from_address).toEqual("foreign@alchemy-test.invalid");
      expect(restored?.settings).toBeUndefined();

      // The test's own out-of-band provider.
      yield* auth0.deleteProvider({});
      expect(yield* tenantProvider).toBeUndefined();
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
