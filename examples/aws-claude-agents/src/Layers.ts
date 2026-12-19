import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Layer from "effect/Layer";
import { EngineerLive } from "./Engineer.process.ts";
import { EstimateLive } from "./Estimate.tool.ts";
import { Smart, SmartLive } from "./Models.ts";
import { Storage } from "./Sessions.ts";
import { Tools } from "./Tools.ts";

/**
 * The Engineer on Claude Managed Agents for Amazon Bedrock. Bedrock runs the
 * agent loop and keeps the transcript; Claude's coding tools run in `Tools`;
 * `Estimate` runs here.
 */
export const Live = EngineerLive.pipe(
  Layer.provide(
    Layer.mergeAll(
      AIAWS.ManagedAgentsCodingTools,
      Storage,
      EstimateLive,
      AI.DefaultModel(Smart),
    ).pipe(
      Layer.provideMerge(Layer.mergeAll(AIAWS.ManagedAgentsHarness({ tools: Tools }), SmartLive)),
    ),
  ),
);
