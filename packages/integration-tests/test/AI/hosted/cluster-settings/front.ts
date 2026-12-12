/** The front of the settings suite: a Docker service that calls the Signer's sessions. */
import * as Docker from "@alchemy.run/docker";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { SettingsDatabase } from "./cluster.ts";
import SettingsLive, { Signer } from "./live.ts";

export default class SettingsFront extends Docker.Service<SettingsFront>()(
  "ClusterSettingsFront",
  Effect.gen(function* () {
    const database = yield* Cluster.Database.Database;
    return {
      main: import.meta.url,
      port: 3000,
      ports: [{ internal: 3000 }],
      networks: database.network?.kind === "docker" ? [{ name: database.network.name }] : [],
    };
  }).pipe(Effect.provide(SettingsDatabase)),
  Effect.gen(function* () {
    const signer = yield* Signer;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://front");
        const [, action, key] = url.pathname.split("/");
        if (action === "ask") {
          const reply = yield* signer.get(key ?? "x").prompt(url.searchParams.get("text") ?? "");
          return yield* HttpServerResponse.json({ answer: reply.text });
        }
        if (action === "env") {
          // What this host was given, by name: never a value.
          return yield* HttpServerResponse.json({
            // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the test reads which names this host holds
            hasSetting: process.env.SIGNER_NAME !== undefined,
          });
        }
        return yield* HttpServerResponse.json({ ready: true });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(SettingsLive)),
) {}
