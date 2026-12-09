import * as hyperdrive from "@distilled.cloud/cloudflare/hyperdrive";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  ReadHyperdrive,
  type HyperdriveConfigInfo,
  type ReadHyperdriveClient,
} from "./ReadHyperdrive.ts";

/** @internal */
export const toHyperdriveConfigInfo = (config: {
  id: string;
  name: string;
  createdOn?: string | null;
}): HyperdriveConfigInfo => ({
  id: config.id,
  name: config.name,
  createdOn: config.createdOn ?? "",
});

/** @internal */
export const makeReadHyperdriveClient = ({
  authorize,
  accountId,
}: AccountAuth): ReadHyperdriveClient => ({
  getConfig: (configId) =>
    authorize(
      Effect.gen(function* () {
        return toHyperdriveConfigInfo(
          yield* hyperdrive.getConfig({ accountId: yield* accountId, hyperdriveId: configId }),
        );
      }).pipe(Effect.catchTag("HyperdriveConfigNotFound", () => Effect.succeed(undefined))),
    ),
  listConfigs: () =>
    authorize(
      Effect.gen(function* () {
        const all = yield* Stream.runCollect(
          hyperdrive.listConfigs.items({ accountId: yield* accountId }),
        );
        return Array.from(all, toHyperdriveConfigInfo);
      }),
    ),
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Hyperdrive Read`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Hyperdrive.ReadHyperdrive
 * @product Hyperdrive
 * @category Storage & Databases
 */
export const ReadHyperdriveHttp = Layer.effect(
  ReadHyperdrive,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("Hyperdrive", "Hyperdrive Read");
    return Effect.fn(function* (options) {
      return makeReadHyperdriveClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
