import { AlchemyContext } from "alchemy/AlchemyContext";
import * as CoreBinding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import {
  type OidcAudienceRequest,
  type OidcIdentity,
  OidcTokenError,
  unpackEnvValue,
} from "alchemy/RuntimeContext";
import {
  makeWorkerRuntimeContext as makeWorkerdRuntimeContext,
  type WorkerRuntimeContext,
} from "alchemy/Workers/Workerd/WorkerRuntimeContext";
import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { WorkflowExport } from "../Workflows/Workflow.ts";
import type { DurableObjectExport } from "./DurableObject.ts";
import type { SqlMigrationsExport } from "./SqlMigrationsRuntime.ts";
import { WebhookHostLive } from "./WebhookHost.ts";
import type { EntrypointExport } from "./WorkerEntrypoint.ts";
import { WorkerExecutionContext, WorkerTypeId } from "./WorkerRuntime.ts";

export type { WorkerRuntimeContext } from "alchemy/Workers/Workerd/WorkerRuntimeContext";

export type WorkerExport =
  | DurableObjectExport
  | WorkflowExport
  | EntrypointExport
  | SqlMigrationsExport;

export const makeWorkerRuntimeContext = (id: string): WorkerRuntimeContext =>
  Object.assign(
    makeWorkerdRuntimeContext(id, {
      type: WorkerTypeId,
      // Every Worker can receive webhooks, so event sources need no host wiring.
      hostServices: WebhookHostLive,
      eventServices: [WorkerExecutionContext],
    }),
    { oidcAudience, oidcToken },
  );

/**
 * Workers OIDC tokens: an `oidc_token` binding issues short-lived JWTs for
 * the Worker's own identity, for the one audience it names. Every token is
 * signed by `https://oidc.cloudflare.com/accounts/<account>` and names the
 * Worker by its immutable ID (`sub = worker:<id>`), which a deleted and
 * recreated Worker doesn't inherit. AWS, GCP and Azure trust that issuer
 * and subject, so a Worker's bindings reach them with no key Alchemy
 * created.
 *
 * See https://blog.cloudflare.com/oidc-workers-bindings.
 */
const OIDC_ISSUER_ORIGIN = "https://oidc.cloudflare.com";

/** `ALCHEMY_OIDC_<name>` holds the binding; `<binding>_AUDIENCE` its audience. */
const oidcBindingName = (name: string) => `ALCHEMY_OIDC_${name}`;
const AUDIENCE_SUFFIX = "_AUDIENCE";

/**
 * Add an `oidc_token` binding for the request's audience to the Worker, and
 * return the issuer and subject of its tokens. A Worker running locally
 * (`alchemy dev`) has no such binding, so it issues nothing.
 */
const oidcAudience = (request: OidcAudienceRequest) =>
  Effect.gen(function* () {
    // Deploy-time only: a Worker bundle drops the rest.
    if (globalThis.__ALCHEMY_RUNTIME__) return undefined;
    const context = yield* Effect.serviceOption(AlchemyContext);
    if (Option.isSome(context) && context.value.dev) return undefined;
    const host = yield* CoreBinding.Host;
    if (host === undefined || host.Type !== WorkerTypeId) return undefined;
    const worker = host as unknown as {
      workerId: Output.Output<string>;
      accountId: Output.Output<string>;
      bind: (name: string, data: unknown) => Effect.Effect<void>;
    };
    const name = oidcBindingName(request.name);
    yield* worker.bind(name, {
      bindings: [
        {
          type: "oidc_token",
          name,
          audience: request.audience,
          ...(request.alg === undefined ? {} : { alg: request.alg }),
        },
      ],
      // The binding doesn't say its audience at runtime; `oidcToken` finds
      // it by this.
      env: { [`${name}${AUDIENCE_SUFFIX}`]: request.audience },
    });
    return {
      issuer: Output.interpolate`${OIDC_ISSUER_ORIGIN}/accounts/${worker.accountId}`,
      subject: Output.interpolate`worker:${worker.workerId}`,
    } satisfies OidcIdentity;
  });

/** The runtime value of an `oidc_token` binding. */
interface OidcTokenBinding {
  getToken(): Promise<string>;
}

/**
 * Mint a token for `audience` with the `oidc_token` binding that
 * {@link oidcAudience} added for it. Each call signs a fresh JWT that lives
 * five minutes.
 */
const oidcToken = (audience: string) =>
  Effect.gen(function* () {
    const env = Option.getOrUndefined(yield* Effect.serviceOption(WorkerEnvironment)) as
      | Record<string, unknown>
      | undefined;
    const key = Object.keys(env ?? {}).find(
      (key) =>
        key.startsWith(oidcBindingName("")) &&
        key.endsWith(AUDIENCE_SUFFIX) &&
        unpackEnvValue(env![key] as string | undefined) === audience,
    );
    const binding = key && (env![key.slice(0, -AUDIENCE_SUFFIX.length)] as OidcTokenBinding);
    if (!binding || typeof binding.getToken !== "function") {
      return yield* new OidcTokenError({
        message: `This Worker has no oidc_token binding for the audience ${audience}`,
      });
    }
    const token = yield* Effect.tryPromise({
      try: () => binding.getToken(),
      catch: (cause) =>
        new OidcTokenError({ message: `Minting an OIDC token for ${audience}`, cause }),
    });
    return Redacted.make(token);
  });
