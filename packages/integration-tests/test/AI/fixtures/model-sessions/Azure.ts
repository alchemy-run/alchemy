/**
 * The sessions with GPT on Azure, in a Worker, which signs in as the Entra
 * application Alchemy creates for it.
 */
import * as AIAzure from "@alchemy.run/ai/Azure";
import * as Azure from "@alchemy.run/azure";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accounts, Answering, OnOpenCode, OnPi, serve } from "./Sessions.ts";

const model = "gpt-4.1-mini";
const deployment = "sessions";

/** Billed per call: it costs nothing while idle. */
export const Account = Azure.CognitiveServices.Account("SessionsAccount", { location: "eastus" });

export const Deployment = Effect.gen(function* () {
  const account = yield* Account;
  return yield* Azure.CognitiveServices.Deployment("SessionsDeployment", {
    account: account.accountName,
    name: deployment,
    model: { format: "OpenAI", name: model, version: "2025-04-14" },
    sku: { name: "GlobalStandard", capacity: 50 },
  });
});

const GptLive = AIAzure.OpenAIModel(Answering, {
  model,
  account: Account,
  deployment,
  parameters: { store: false },
});

export class PiAzure extends Cloudflare.DurableObject<PiAzure>()(
  "PiAzure",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(GptLive)))),
) {}

export class OpenCodeAzure extends Cloudflare.DurableObject<OpenCodeAzure>()(
  "OpenCodeAzure",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(GptLive)))),
) {}

export default class AzureSessions extends Cloudflare.Worker<AzureSessions>()(
  "AzureSessions",
  { main: import.meta.url },
  Effect.gen(function* () {
    return serve({ "pi/gpt": yield* PiAzure, "opencode/gpt": yield* OpenCodeAzure });
  }),
) {}
