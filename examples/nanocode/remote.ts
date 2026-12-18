import { Api } from "@alchemy.run/nanocode";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

const readTurn = Effect.gen(function* () {
  const baseUrl = yield* Config.NonEmptyString("NANOCODE_URL");
  const token = yield* Config.Redacted("NANOCODE_TOKEN");
  const session = yield* Config.NonEmptyString("NANOCODE_SESSION");
  const requestId = yield* Config.NonEmptyString("NANOCODE_REQUEST_ID");
  const report = yield* Api.getTurn({ session, requestId }).pipe(
    Effect.provide(Api.Credentials.fromConfig({ baseUrl, token })),
  );
  return report.status;
});

console.log(await Effect.runPromise(readTurn.pipe(Effect.provide(FetchHttpClient.layer))));
