import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Deposits } from "../catch-up/ledger.ts";
import { After, benchWorker, hosted } from "./worker.ts";

/** The view deploy with other code and the same consumers: a new Worker version, nothing to backfill. */
export default class DomainBenchWorker extends Cloudflare.Worker<DomainBenchWorker>()(
  "DomainBenchWorker",
  { main: import.meta.url, env: { CODE: "2" } },
  benchWorker("v2-code", { kind: "deposits", view: Deposits }).pipe(
    Effect.provide(hosted(After.layer(Layer.empty))),
  ),
) {}
