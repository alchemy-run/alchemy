import { Credentials } from "@distilled.cloud/auth0/Credentials";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";

class DeployClientUnknown extends Data.TaggedError("DeployClientUnknown")<{
  readonly message: string;
}> {}

const Subject = Schema.fromJsonString(Schema.Struct({ sub: Schema.String }));

/**
 * Client ID of the application the deploy authenticates as, read from its
 * Management API token (`sub` is `<client id>@clients`), so the suites run
 * on a profile's credentials as well as on `AUTH0_*` variables.
 */
export const deployClientId = Effect.gen(function* () {
  const { token } = yield* yield* Credentials;
  const payload = String(reveal(token)).split(".")[1] ?? "";
  const claims = yield* Effect.fromResult(Base64Url.decodeString(payload)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Subject)),
  );
  if (!claims.sub.endsWith("@clients")) {
    return yield* new DeployClientUnknown({ message: `The token's subject is ${claims.sub}` });
  }
  return claims.sub.slice(0, -"@clients".length);
});
