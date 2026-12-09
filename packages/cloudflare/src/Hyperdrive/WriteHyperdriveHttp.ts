import * as hyperdrive from "@distilled.cloud/cloudflare/hyperdrive";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadHyperdriveClient, toHyperdriveConfigInfo } from "./ReadHyperdriveHttp.ts";
import { WriteHyperdrive } from "./WriteHyperdrive.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Hyperdrive Write`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Hyperdrive.WriteHyperdrive
 * @product Hyperdrive
 * @category Storage & Databases
 */
export const WriteHyperdriveHttp = Layer.effect(
  WriteHyperdrive,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("Hyperdrive", "Hyperdrive Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadHyperdriveClient(auth),
        createConfig: (name, origin) =>
          authorize(
            Effect.gen(function* () {
              return toHyperdriveConfigInfo(
                yield* hyperdrive.createConfig({
                  accountId: yield* accountId,
                  name,
                  origin: {
                    scheme: origin.scheme,
                    host: origin.host,
                    port: origin.port ?? (origin.scheme === "mysql" ? 3306 : 5432),
                    database: origin.database,
                    user: origin.user,
                    password: Redacted.value(origin.password),
                  },
                }),
              );
            }),
          ),
        deleteConfig: (configId) =>
          authorize(
            Effect.gen(function* () {
              yield* hyperdrive.deleteConfig({
                accountId: yield* accountId,
                hyperdriveId: configId,
              });
            }).pipe(Effect.catchTag("HyperdriveConfigNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
