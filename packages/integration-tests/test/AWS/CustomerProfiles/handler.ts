import * as CustomerProfiles from "@alchemy.run/aws/CustomerProfiles";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

export class IntentsTestFunction extends Lambda.Function<Lambda.Function>()(
  "IntentsTestFunction",
) {}

export default IntentsTestFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    // The domain the bindings read. Only PRICE_SENSITIVITY is enabled, so a
    // request for LAST_SEARCH_INTENT comes back as INTENT_NOT_ENABLED.
    const domain = yield* CustomerProfiles.Domain("BindingDomain", {
      defaultExpirationDays: 30,
    });
    yield* CustomerProfiles.IntentDefinition("BindingIntents", {
      domainName: domain.domainName,
      intents: [{ PriceSensitivityConfig: { Enabled: true } }],
    });
    const DomainName = yield* domain.domainName;

    const batchGetIntentForProfile = yield* CustomerProfiles.BatchGetIntentForProfile(domain);
    const listIntentTypes = yield* CustomerProfiles.ListIntentTypes();

    const bound = { batchGetIntentForProfile, listIntentTypes };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;

        if (request.method === "GET" && pathname === "/bindings") {
          return yield* HttpServerResponse.json({
            bound: Object.keys(bound),
            domainName: yield* DomainName,
          });
        }

        if (request.method === "GET" && pathname === "/intent-types") {
          const { Items } = yield* listIntentTypes({ IntentDomain: "DEFAULT" });
          return yield* HttpServerResponse.json({
            groups: Items.map((group) => ({
              intentDomain: group.IntentDomain,
              types: group.Types.map((type) => type.IntentType),
            })),
          });
        }

        // The DomainName is injected from the binding. An unknown profile is
        // reported as a typed tag, not as a 500.
        if (request.method === "GET" && pathname === "/intents") {
          const result = yield* batchGetIntentForProfile({
            IntentDomain: "DEFAULT",
            Intents: ["PRICE_SENSITIVITY", "LAST_SEARCH_INTENT"],
            KeyName: "_profileId",
            KeyValues: [Redacted.make(url.searchParams.get("profileId") ?? "")],
          }).pipe(
            Effect.map((response) => ({
              intents: response.Intents.map((intent) => intent.IntentType),
              errors: response.Errors.map((error) => ({
                intentType: error.IntentType,
                code: error.Code,
              })),
            })),
            Effect.catchTag("ResourceNotFoundException", (error) =>
              Effect.succeed({ notFound: error.message ?? "" }),
            ),
          );
          return yield* HttpServerResponse.json(result);
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        CustomerProfiles.BatchGetIntentForProfileHttp,
        CustomerProfiles.ListIntentTypesHttp,
      ),
    ),
  ),
);
