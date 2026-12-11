import { getReviewAgent } from "@distilled.cloud/depot/review-agents";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { GetReviewAgent } from "./GetReviewAgent.ts";

/** HTTP implementation of the GetReviewAgent binding. */
export const GetReviewAgentHttp = Layer.effect(
  GetReviewAgent,
  Effect.gen(function* () {
    const call = yield* getReviewAgent;
    return (agentId: string) => Effect.succeed(() => call({ agentId: agentId }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
