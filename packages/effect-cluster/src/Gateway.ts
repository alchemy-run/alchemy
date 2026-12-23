/**
 * Where a caller reaches the runners you launch yourself: the URL of their
 * gateway and its token, as a Layer.
 *
 * @module
 */
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

/** Where the runners' gateway is, and how a caller proves it may use it. */
export interface GatewaySettings {
  /**
   * The URL of the runners' gateway: a Service in front of the runners'
   * gateway port (34500 unless `Runner.layerSettings` set another).
   */
  readonly url: string;
  /** The token the runners were given as `gatewayToken`. */
  readonly token: Redacted.Redacted<string>;
}

/** The gateway `layerClient` reaches the runners through. */
export class Gateway extends Context.Service<Gateway, GatewaySettings>()(
  "alchemy/Cluster/Gateway",
) {}

/**
 * The gateway's settings, as a Layer.
 *
 * ### Reaching your runners
 * **Example:** A gateway at a known URL
 * ```typescript
 * const Runners = Cluster.Gateway.layer({
 *   url: "http://bank-runners.bank.svc.cluster.local:34500",
 *   token: Redacted.make(token),
 * });
 * ```
 *
 * @layer
 * @provides Cluster.Gateway
 */
export const layer = (settings: GatewaySettings): Layer.Layer<Gateway> =>
  Layer.succeed(Gateway, settings);

/**
 * The gateway's settings, read with Effect's `Config`.
 *
 * ### Reaching your runners
 * **Example:** A gateway read from the environment
 * ```typescript
 * const Runners = Cluster.Gateway.layerConfig(
 *   Config.all({
 *     url: Config.String("BANK_GATEWAY"),
 *     token: Config.Redacted("GATEWAY_TOKEN"),
 *   }),
 * );
 * ```
 *
 * @layer
 * @provides Cluster.Gateway
 */
export const layerConfig = (
  settings: Config.Config<GatewaySettings>,
): Layer.Layer<Gateway, Config.ConfigError> => Layer.effect(Gateway, settings);
