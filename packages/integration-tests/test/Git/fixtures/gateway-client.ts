import * as AWS from "@alchemy.run/aws";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { answerOrigin, GitOriginLive } from "./gateway-origin.ts";

/**
 * A Lambda function whose gateway, a Lambda Web Function, forwards to the
 * git host. It answers with the origin a sandbox would be given: the
 * gateway's URL and a token for it.
 *
 * Both are on Lambda because the git host is a Worker: a Worker gateway
 * cannot fetch a workers.dev host of its own account (error 1042), and a
 * Lambda gateway builds its host's program, which a Worker's is not.
 */
export default class GitGatewayClient extends AWS.Lambda.Function<GitGatewayClient>()(
  "GitGatewayLambdaClient",
  { main: import.meta.filename, timeout: Duration.seconds(30), functionUrl: true },
  answerOrigin.pipe(Effect.provide(GitOriginLive.pipe(Layer.provide(AWS.Lambda.SandboxGateway)))),
) {}
