import * as SipWebhooks from "@distilled.cloud/cloudflare/SipWebhooks";
import * as TimingSafeEqualNode from "@distilled.cloud/core/timing-safe-equal-node";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { WebhookHost } from "alchemy/WebhookHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import type { SipConfig } from "./SipConfig.ts";
import {
  SipEventSource,
  sipEventsPath,
  sipSigningSecretEnvName,
  type ConsumeSipEventsProps,
  type SipEvent,
  type SipEventSourceService,
} from "./SipEventSource.ts";

/**
 * `Cloudflare.Calls.consumeSipEvents` on any {@link WebhookHost}.
 *
 * Deploy-time: generates a signing secret, binds it onto the host, and binds
 * the host's event route onto the dial-in address as its webhook. Under
 * `alchemy dev` the host is on localhost, which Cloudflare can't reach, so
 * the address keeps the webhook of its last deploy, and a new address is
 * created parked: calls to it ring unanswered until a deploy.
 *
 * Runtime: claims requests on the address's path, rejects any that aren't
 * signed with the secret within five minutes, and runs the handler once per
 * delivery. It answers `204` when the handler succeeds.
 *
 * @layer
 * @provides Cloudflare.Calls.SipEventSource
 * @product Calls
 * @category Media
 */
export const SipEventSourceLive = Layer.effect(
  SipEventSource,
  Effect.gen(function* () {
    const host = yield* WebhookHost;

    return Effect.fn(function* (
      line: SipConfig,
      props: ConsumeSipEventsProps,
      process: (event: SipEvent) => Effect.Effect<void, never, never>,
    ) {
      const path = sipEventsPath(line, props);

      // 32 random bytes as hex: the 64 lowercase hexadecimal characters the
      // SIP API requires.
      const signingSecret = (yield* Namespace.push(
        host.LogicalId,
        Random(`${line.LogicalId}SipSigningSecret`),
      )).text;

      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const context = yield* Effect.serviceOption(AlchemyContext);
        if (Option.isSome(context) && context.value.dev) {
          yield* Effect.logWarning(
            `Cloudflare.Calls.consumeSipEvents: ${line.LogicalId} is not pointed at ${path} under alchemy dev; Cloudflare only delivers to public HTTPS URLs, so deploy to receive calls.`,
          );
        } else {
          // A binding, not a prop: the webhook depends on the host's URL,
          // and the address is declared without it.
          yield* line.bind(`${host.LogicalId}:${path}`, {
            webhook: { url: Output.interpolate`${host.url}${path}`, signingSecret },
          });
        }
      }

      // Registers the secret on the host at deploy, reads it back at runtime.
      const secret = yield* Output.named(
        Output.asOutput(signingSecret),
        sipSigningSecretEnvName(line),
      );

      yield* host.route(path, (request) => handleDelivery(request, secret, process));
    }) as SipEventSourceService;
  }),
);

const handleDelivery = <Req>(
  request: Request,
  secret: Effect.Effect<Redacted.Redacted<string> | undefined>,
  process: (event: SipEvent) => Effect.Effect<void, never, Req>,
): Effect.Effect<Response, never, Req> =>
  Effect.gen(function* () {
    if (request.method !== "POST") {
      return new Response("method not allowed", { status: 405 });
    }
    const resolved = yield* secret;
    if (resolved === undefined) {
      return new Response("signing secret missing", { status: 500 });
    }
    // The signature covers the body's bytes: read them before any parsing.
    const payload = new Uint8Array(yield* Effect.promise(() => request.arrayBuffer()));
    const event = yield* SipWebhooks.constructEvent({
      payload,
      headers: request.headers,
      secret: resolved,
    }).pipe(
      // node:crypto's constant-time compare; Workers have it under nodejs_compat.
      Effect.provide(TimingSafeEqualNode.layer),
      Effect.result,
    );
    // A 4xx stops Cloudflare's redelivery of a delivery that can never pass.
    if (Result.isFailure(event)) {
      return new Response(event.failure.message, {
        status: event.failure._tag === "CloudflareSipWebhookSignatureError" ? 401 : 400,
      });
    }
    yield* process(event.success).pipe(Effect.orDie);
    return new Response(null, { status: 204 });
  });
