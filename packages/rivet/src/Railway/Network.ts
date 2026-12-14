/**
 * A Railway project's private network a control plane's private address
 * (`*.railway.internal`) is on. Pools run their nodes in the same project
 * and environment to reach it.
 */
export interface Network {
  readonly kind: "railway";
  /** The Railway Project the control plane runs in (a `Railway.Project`). */
  readonly project: unknown;
  /**
   * The environment the control plane runs in (a `Railway.Environment`),
   * when not the project's primary one.
   */
  readonly environment?: unknown;
}

/** A Railway project's private network, for `Rivet.ControlPlane`'s `network`. */
export const Network = (props: Omit<Network, "kind">): Network => ({
  kind: "railway",
  ...props,
});
