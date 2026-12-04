import { createHash } from "node:crypto";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "credentials-handler.ts");

/** The key AgentCore Identity is given at deploy. It is not a secret of anything. */
export const TEST_API_KEY = "alchemy-test-broker-key-7f3a";

export class AgentCoreCredentialsFunction extends Lambda.Function<Lambda.Function>()(
  "AgentCoreCredentialsFunction",
) {}

export default AgentCoreCredentialsFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const provider = yield* AgentCore.ApiKeyCredentialProvider("BrokerKey", {
      apiKey: Redacted.make(TEST_API_KEY),
    });
    const identity = yield* AgentCore.WorkloadIdentity("BrokerIdentity");
    const readKey = yield* AgentCore.GetResourceApiKey(provider, { as: identity });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        if (url.pathname === "/key") {
          // Answers with the key's hash, and with the typed tag when the read is refused.
          return yield* readKey().pipe(
            Effect.flatMap((key) =>
              Effect.sync(() => ({
                sha256: createHash("sha256").update(Redacted.value(key)).digest("hex"),
              })),
            ),
            Effect.catch((error) =>
              Effect.succeed({ error: error._tag, message: String(error.message ?? "") }),
            ),
            Effect.flatMap((body) => HttpServerResponse.json(body)),
          );
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(AgentCore.GetResourceApiKeyHttp)),
);
