import * as Cloudflare from "@alchemy.run/cloudflare";
import type * as Effect from "effect/Effect";

export const Content = Cloudflare.R2.Bucket("Content", { forceDestroy: true });

export const Cache = Cloudflare.KV.Namespace("Cache");

export const Database = Cloudflare.D1.Database("Database");

/** The stage the suite deploys beside its own, reached with refs. */
export const liveStage = (stage: string) => `${stage}-live`;

/** Answers with the stage it runs in. Deployed to both stages. */
export class StageApi extends Cloudflare.Worker<StageApi, { stage: () => Effect.Effect<string> }>()(
  "StageApi",
) {}
