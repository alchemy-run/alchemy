import * as Retry from "@distilled.cloud/braintrust/Retry";
import * as Send from "@distilled.cloud/core/send";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * How a group of Braintrust bindings sends its requests.
 *
 * Unset fields keep the binding's default: Distilled's transient retry, and
 * redirects followed by reads but rejected by trace writes.
 */
export interface TransportPolicy {
  /**
   * Retry policy for each call. `false` sends each request once.
   * @default Distilled's transient retry
   */
  readonly retry?: Retry.Policy | false;
  /**
   * `"reject"` fails a call that answers with a redirect, so a write is never
   * sent to a second origin.
   * @default "follow" for reads, "reject" for trace writes
   */
  readonly redirects?: Send.RedirectPolicy;
  /** Deadline for each call, retries included. A call past it fails with `TimeoutError`. */
  readonly timeout?: Duration.Input;
}

/** The transport policy of the bindings below it. Empty unless {@link transport} provides one. */
export const Transport = Context.Reference<TransportPolicy>("Braintrust/Transport", {
  defaultValue: () => ({}),
});

/**
 * Set the transport policy of the Braintrust bindings it is provided to.
 *
 * ### Bounding a trace writer
 * **Example:** One attempt, two seconds, no redirects
 * ```typescript
 * const traces = Braintrust.Traces.WriteHttp.pipe(
 *   Layer.provide(Braintrust.transport({ retry: false, timeout: "2 seconds" })),
 * );
 * ```
 */
export const transport = (policy: TransportPolicy) => Layer.succeed(Transport, policy);

/** Run a Braintrust call under `policy`: retry and redirects per request, the timeout over the whole call. */
export const withTransport =
  (policy: TransportPolicy) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | Cause.TimeoutError, R> => {
    let call = effect;
    if (policy.retry === false) call = Retry.none(call);
    else if (policy.retry !== undefined) call = Retry.policy(policy.retry)(call);
    if (policy.redirects !== undefined) {
      call = Effect.provideService(call, Send.Redirects, policy.redirects);
    }
    return policy.timeout === undefined ? call : Effect.timeout(call, policy.timeout);
  };

/**
 * A trace write's policy: redirects are rejected unless the group's policy
 * says otherwise, so a span batch is never sent to a second origin.
 */
export const writeTransport = (policy: TransportPolicy): TransportPolicy => ({
  redirects: "reject",
  ...policy,
});

/**
 * A feedback write's policy. Each feedback call records a new event, so a
 * replayed request would count twice: it is sent once, never retried and
 * never redirected, whatever the group's policy. Only its timeout applies.
 */
export const feedbackTransport = (policy: TransportPolicy): TransportPolicy => ({
  ...policy,
  retry: false,
  redirects: "reject",
});
