import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Credentials from "@distilled.cloud/braintrust/Credentials";
import * as Organizations from "@distilled.cloud/braintrust/organizations";
import * as ServiceTokens from "@distilled.cloud/braintrust/service_tokens";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { logLevel, test, testName } from "./helpers.ts";

const SERVICE_ACCOUNT_ID = process.env.BRAINTRUST_TEST_SERVICE_ACCOUNT_ID;

// User API keys can create service accounts, but minting their credentials
// requires a UI session or an existing owner service token.
test.provider.skipIf(!!SERVICE_ACCOUNT_ID)(
  "service accounts can be created and removed, and user API keys receive typed token rejection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const orgs = yield* Organizations.getOrganization({});
      expect(orgs.objects).toHaveLength(1);
      const org_id = orgs.objects[0]!.id;
      const created = yield* Organizations.updateOrganizationMembers({
        org_id,
        invite_users: {
          service_accounts: [{ name: testName("service-account", stack.stage) }],
          send_invite_emails: false,
        },
      });
      const ids = created.added_users?.map((user) => user.id) ?? [];
      let unexpectedTokenId: string | undefined;
      yield* Effect.gen(function* () {
        expect(created.status).toBe("success");
        expect(ids).toHaveLength(1);
        const result = yield* ServiceTokens.createServiceToken({
          name: testName("rejected-token", stack.stage),
          service_account_id: ids[0]!,
          expires_in_seconds: 600,
        }).pipe(Effect.result);
        if (Result.isSuccess(result)) unexpectedTokenId = result.success.id;
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure._tag).toBe("Forbidden");
          expect(result.failure.message).toContain(
            "Cannot create a service token. Use the Braintrust UI or a service token instead.",
          );
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            unexpectedTokenId
              ? ServiceTokens.deleteServiceTokenByServiceTokenId({
                  service_token_id: unexpectedTokenId,
                })
              : Effect.void,
          ).pipe(
            Effect.ensuring(
              Organizations.updateOrganizationMembers({ org_id, remove_users: { ids } }).pipe(
                Effect.tap((removed) => Effect.sync(() => expect(removed.status).toBe("success"))),
                Effect.ensuring(stack.destroy().pipe(Effect.orDie)),
                Effect.orDie,
              ),
            ),
            Effect.orDie,
          ),
        ),
      );
    }).pipe(logLevel),
  { tags: ["provider:braintrust", "provider:braintrust:service-token", "live"], timeout: 60_000 },
);

test.provider.skipIf(!SERVICE_ACCOUNT_ID)(
  "create, read, replace, authenticate with, and delete a Braintrust ServiceToken",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("svc-token", stack.stage);
      const get = (id: string) =>
        ServiceTokens.getServiceTokenByServiceTokenId({ service_token_id: id }).pipe(
          Effect.catchTag("ResourceNotFound", () => Effect.undefined),
        );
      const deploy = (name: string) =>
        stack.deploy(
          Braintrust.ServiceToken("Token", {
            name,
            service_account_id: SERVICE_ACCOUNT_ID!,
            expires_in_seconds: 600,
          }),
        );

      const created = yield* deploy(name);
      expect(created.id).toBeTruthy();
      expect(Redacted.value(created.key)).toBeTruthy();
      expect(yield* get(created.id)).toMatchObject({
        name,
        service_account_id: SERVICE_ACCOUNT_ID,
      });

      const resolveCredentials = yield* Credentials.Credentials;
      const credentials = yield* resolveCredentials;
      const orgs = yield* Organizations.getOrganization({}).pipe(
        Effect.provide(
          Credentials.fromApiKey({ apiKey: created.key, apiBaseUrl: credentials.apiBaseUrl }),
        ),
      );
      expect(orgs.objects.some((org) => org.id === created.org_id)).toBe(true);

      const unchanged = yield* deploy(name);
      expect(unchanged.id).toBe(created.id);
      expect(Redacted.value(unchanged.key) === Redacted.value(created.key)).toBe(true);

      const replaced = yield* deploy(`${name}-replaced`);
      expect(replaced.id).not.toBe(created.id);
      expect(yield* get(replaced.id)).toMatchObject({ name: `${name}-replaced` });
      expect(yield* get(created.id)).toBeUndefined();

      yield* stack.destroy();
      yield* stack.destroy();
      expect(yield* get(replaced.id)).toBeUndefined();
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)), logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:service-token", "live"],
    timeout: 90_000,
  },
);
