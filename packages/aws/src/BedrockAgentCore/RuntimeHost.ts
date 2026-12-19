/**
 * What a runtime's bootstrap offers the program it loads: a module whose
 * default export is a Layer (`AgentCore.layerObjectHost` under it) hands the
 * bootstrap the runtime it holds, and the bootstrap serves that.
 *
 * @module
 */
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/**
 * Present only inside an `AWS.BedrockAgentCore.Runtime`'s microVM, while its
 * program's default export is built. `host` takes the built runtime (its
 * `Self`) when that export is a Layer that holds one, rather than the runtime
 * itself.
 */
export class RuntimeHost extends Context.Service<
  RuntimeHost,
  { readonly host: (self: Context.Context<never>) => Effect.Effect<void> }
>()("AWS.BedrockAgentCore.RuntimeHost") {}
