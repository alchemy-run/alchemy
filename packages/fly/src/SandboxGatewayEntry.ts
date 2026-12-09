import { gateway } from "alchemy/Gateway/Process";
// The program of the Service a `SandboxGateway` layer deploys.
// `virtual:alchemy-gateway-program` is the sandbox's own `main`: the gateway
// runs the same program's Construction to build its bindings, and never its
// handlers.
// @ts-expect-error resolved by the gateway's bundler plugin
import program from "virtual:alchemy-gateway-program";
import { flyOidcToken } from "./internal/Oidc.ts";

export default gateway(program, {
  // A Machine mints OIDC tokens, so AWS and GCP bindings sign in as the
  // gateway's App without a key.
  oidcToken: flyOidcToken,
  // Fly's proxy holds a request body past 10 MB until the answer begins.
  answerEarly: true,
});
