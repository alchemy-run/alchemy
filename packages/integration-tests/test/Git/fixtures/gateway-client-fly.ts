import * as AWS from "@alchemy.run/aws";
import * as Fly from "@alchemy.run/fly";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { answerOrigin, GitOriginLive } from "./gateway-origin.ts";

/**
 * The same Lambda function as `gateway-client.ts`, whose gateway is a Fly
 * Service: a process on a Machine, with no limit on a request's duration.
 */
export default class GitGatewayFlyClient extends AWS.Lambda.Function<GitGatewayFlyClient>()(
  "GitGatewayFlyClient",
  { main: import.meta.filename, timeout: Duration.seconds(30), functionUrl: true },
  answerOrigin.pipe(Effect.provide(GitOriginLive.pipe(Layer.provide(Fly.SandboxGateway())))),
) {}
