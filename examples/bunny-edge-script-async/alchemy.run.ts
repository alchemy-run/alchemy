import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export const Files = Bunny.Storage.StorageZone("Files", {});

// An async script: `main` is an ordinary handler file. A plain `env` value
// becomes an edge script variable, a `Redacted` one a secret.
export const Api = Effect.gen(function* () {
  const files = yield* Files;
  return yield* Bunny.Scripting.EdgeScript("Api", {
    main: "./src/api.ts",
    env: {
      GREETING: "hello",
      STORAGE_HOSTNAME: files.storageHostname,
      STORAGE_ZONE: files.name,
      STORAGE_PASSWORD: files.password,
    },
  });
});

/** The environment `src/api.ts` is typed with. */
export type ApiEnv = Bunny.Scripting.InferEnv<typeof Api>;

export default Alchemy.Stack(
  "BunnyEdgeScriptAsyncExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const files = yield* Files;
    const api = yield* Api;

    return {
      url: api.url.as<string>(),
      scriptId: api.scriptId,
      zoneName: files.name,
      region: files.region,
      password: files.password,
    };
  }),
);
