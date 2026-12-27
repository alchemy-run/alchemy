/**
 * The sessions with Claude through an AI Gateway, in a Worker. What pays for
 * a request is a key the Worker sends (`own`), one the gateway keeps
 * (`stored`), or Cloudflare's Unified Billing (`billed`).
 */
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accounts, Answering, OnOpenCode, OnPi, serve } from "./Sessions.ts";

const model = "claude-haiku-5-5";

export const Store = Cloudflare.SecretsStore.Store("ClaudeStore");

/** Keeps no key. */
export const Keyless = Cloudflare.AI.Gateway("ClaudeKeyless", { collectLogs: true });

/** Keeps the key `StoredKey` gives it. */
export const Keeper = Effect.gen(function* () {
  const store = yield* Store;
  return yield* Cloudflare.AI.Gateway("ClaudeKeeper", {
    collectLogs: true,
    storeId: store.storeId,
  });
});

export const StoredKey = Effect.gen(function* () {
  const store = yield* Store;
  const gateway = yield* Keeper;
  return yield* Cloudflare.AI.ProviderKey("ClaudeKey", {
    store,
    gatewayId: gateway.gatewayId,
    providerSlug: "anthropic",
    value: yield* Config.Redacted("ANTHROPIC_API_KEY"),
  });
});

const OwnLive = AICloudflare.AnthropicModel(Answering, {
  model,
  gateway: Keyless,
  apiKey: Config.Redacted("ANTHROPIC_API_KEY"),
}).pipe(Layer.orDie);
const StoredLive = AICloudflare.AnthropicModel(Answering, { model, gateway: Keeper });
const BilledLive = AICloudflare.AnthropicModel(Answering, { model, gateway: Keyless });

export class PiOwn extends Cloudflare.DurableObject<PiOwn>()(
  "PiOwn",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(OwnLive)))),
) {}

export class PiStored extends Cloudflare.DurableObject<PiStored>()(
  "PiStored",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(StoredLive)))),
) {}

export class PiBilled extends Cloudflare.DurableObject<PiBilled>()(
  "PiBilled",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(BilledLive)))),
) {}

export class OpenCodeOwn extends Cloudflare.DurableObject<OpenCodeOwn>()(
  "OpenCodeOwn",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(OwnLive)))),
) {}

export class OpenCodeStored extends Cloudflare.DurableObject<OpenCodeStored>()(
  "OpenCodeStored",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(StoredLive)))),
) {}

export default class GatewaySessions extends Cloudflare.Worker<GatewaySessions>()(
  "GatewaySessions",
  { main: import.meta.url },
  Effect.gen(function* () {
    return serve({
      "pi/own": yield* PiOwn,
      "pi/stored": yield* PiStored,
      "pi/billed": yield* PiBilled,
      "opencode/own": yield* OpenCodeOwn,
      "opencode/stored": yield* OpenCodeStored,
    });
  }),
) {}
