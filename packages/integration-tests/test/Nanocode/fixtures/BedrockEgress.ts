import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NanocodeAWS from "@alchemy.run/nanocode/AWS";
import * as Effect from "effect/Effect";
import { bedrockModel } from "./LiveModels.ts";

/**
 * The Agent's model egress: it holds no key, and signs each Messages request
 * as the IAM role that trusts this Worker's own OIDC tokens.
 */
export default class BedrockEgress extends Cloudflare.Worker<BedrockEgress>()(
  "BedrockEgress",
  { main: import.meta.url, workersDev: false, compatibility: { flags: ["nodejs_compat"] } },
  Effect.flatMap(Effect.orDie(bedrockModel), NanocodeAWS.bedrockEgress).pipe(
    Effect.provide(AWS.Bedrock.AnthropicMessagesHttp),
  ),
) {}
