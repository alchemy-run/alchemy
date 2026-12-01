import { Credentials } from "@distilled.cloud/yandex-cloud/Credentials";
import { TokenRequestFailed } from "@distilled.cloud/yandex-cloud/Errors";
/**
 * The entry of a bundled `YandexCloud.Functions.Function`. The generated
 * entry imports this module and the user's `main`, and exports
 * `handler(event, context)`: Cloud Functions calls it with an HTTP event
 * (`httpMethod`, `headers`, `queryStringParameters`, `body`,
 * `isBase64Encoded`) and expects `{ statusCode, headers, body,
 * isBase64Encoded }` back — the API Gateway v1 shape Lambda uses too.
 *
 * Bindings reach Yandex Cloud with the function's own IAM token, which
 * Cloud Functions passes on every call in `context.token` when the version
 * runs as a service account.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { safeHttpEffect } from "alchemy/Http";
import { makeEntrypointLayer, RuntimeConfigProviderLive } from "alchemy/Runtime";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import { StackContext } from "alchemy/StackContext";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import type { FunctionRuntimeContext } from "./FunctionRuntimeContext.ts";

/** The HTTP event Cloud Functions passes a function invoked over HTTPS. */
export interface HttpEvent {
  readonly httpMethod?: string;
  readonly path?: string;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly multiValueHeaders?: Record<string, string[]>;
  readonly queryStringParameters?: Record<string, string>;
  readonly multiValueQueryStringParameters?: Record<string, string[]>;
  readonly body?: string;
  readonly isBase64Encoded?: boolean;
}

/** The invocation context; `token` is the function's IAM token. */
export interface FunctionContext {
  readonly functionName?: string;
  readonly token?: { readonly access_token?: string; readonly expires_in?: number };
}

export interface HttpResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: boolean;
}

const TEXT = /^(text\/|application\/(json|javascript|xml|x-www-form-urlencoded)|$)/;

const isText = (contentType: string | null) => TEXT.test((contentType ?? "").split(";")[0]!);

/** The latest IAM token Cloud Functions handed this instance. */
let currentToken: string | undefined;

const rememberToken = (context: FunctionContext | undefined) => {
  const token = context?.token?.access_token;
  if (token !== undefined && token !== "") currentToken = token;
};

/**
 * Credentials for bindings inside the function: the token of the call in
 * progress. A function without a service account has none.
 */
const FunctionCredentials = Layer.succeed(
  Credentials,
  Effect.suspend(() =>
    currentToken === undefined
      ? Effect.fail(
          new TokenRequestFailed({
            message:
              "This Cloud Function runs without a service account, so it has no IAM token for its bindings.",
          }),
        )
      : Effect.succeed({ iamToken: Redacted.make(currentToken) }),
  ),
);

export const toRequest = (event: HttpEvent): Request => {
  const headers = new Headers();
  for (const [key, values] of Object.entries(event.multiValueHeaders ?? {})) {
    for (const value of values) headers.append(key, value);
  }
  for (const [key, value] of Object.entries(event.headers ?? {})) {
    if (!headers.has(key)) headers.set(key, value);
  }
  const host =
    headers.get("x-forwarded-host") ?? headers.get("host") ?? "functions.yandexcloud.net";
  const query = new URLSearchParams();
  for (const [key, values] of Object.entries(event.multiValueQueryStringParameters ?? {})) {
    for (const value of values) query.append(key, value);
  }
  for (const [key, value] of Object.entries(event.queryStringParameters ?? {})) {
    if (!query.has(key)) query.set(key, value);
  }
  const search = query.toString();
  const path = event.path || event.url || "/";
  const url = `https://${host}${path.startsWith("/") ? path : `/${path}`}${search ? `?${search}` : ""}`;
  const method = (event.httpMethod ?? "GET").toUpperCase();
  const raw = event.body;
  const body =
    method === "GET" || method === "HEAD" || raw === undefined || raw === ""
      ? undefined
      : event.isBase64Encoded
        ? Buffer.from(raw, "base64")
        : raw;
  return new Request(url, { method, headers, body });
};

export const toResult = async (response: Response): Promise<HttpResult> => {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = isText(response.headers.get("content-type"));
  return {
    statusCode: response.status,
    headers: Object.fromEntries(response.headers),
    body: text ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("base64"),
    isBase64Encoded: !text,
  };
};

/** `handler(event, context)` for an Effect program: builds its layers once per instance. */
export const makeEffectHandler = (entrypoint: unknown) => {
  const instanceScope = Scope.makeUnsafe();
  const tag = Self as unknown as Context.Service<never, { RuntimeContext: FunctionRuntimeContext }>;
  const platform = Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    RuntimeConfigProviderLive,
    FunctionCredentials,
    Layer.effect(
      StackContext,
      Effect.sync(() => ({
        // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the bridge's own process facts, set by the deploy
        name: process.env.ALCHEMY_STACK_NAME ?? "YandexCloudFunction",
        // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the bridge's own process facts, set by the deploy
        stage: process.env.ALCHEMY_STAGE ?? "runtime",
        bindings: {},
        resources: {},
        actions: {},
      })),
    ),
  );
  const build = Layer.buildWithScope(
    makeEntrypointLayer(tag, entrypoint).pipe(Layer.provideMerge(platform)),
    instanceScope,
  ).pipe(
    Effect.flatMap((built) =>
      tag.pipe(
        Effect.flatMap((host) =>
          host.RuntimeContext.handler.pipe(
            Effect.map((served) => ({ ...served, runtime: host.RuntimeContext, built })),
          ),
        ),
        Effect.provideContext(built),
      ),
    ),
    Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? Infinity : 0)),
    Effect.runSync,
  );

  return async (event: HttpEvent, context?: FunctionContext): Promise<HttpResult> => {
    rememberToken(context);
    const request = toRequest(event);
    const response = await Effect.gen(function* () {
      const served = yield* build;
      const services = Context.mergeAll(
        served.built,
        served.context,
        Context.make(RuntimeContext, served.runtime),
        Context.make(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
      );
      const effectContext = yield* Effect.context<never>();
      const res = yield* safeHttpEffect(served.handler).pipe(Effect.provideContext(services));
      return HttpServerResponse.toWeb(res, {
        withoutBody: request.method === "HEAD",
        context: effectContext,
      });
    }).pipe(Effect.scoped, Effect.runPromise);
    return toResult(response);
  };
};

/**
 * `handler(event, context)` for an async module exporting
 * `fetch(request, env)`: `env` is the function's environment.
 */
export const makeAsyncHandler = (exported: unknown) => {
  const fetch =
    typeof exported === "function"
      ? exported
      : (exported as { fetch?: unknown } | undefined)?.fetch;
  return async (event: HttpEvent, context?: FunctionContext): Promise<HttpResult> => {
    rememberToken(context);
    if (typeof fetch !== "function") {
      return {
        statusCode: 500,
        headers: { "content-type": "text/plain" },
        body: "main exports no fetch handler",
        isBase64Encoded: false,
      };
    }
    const response = (await fetch(toRequest(event), process.env)) as Response;
    return toResult(response);
  };
};
