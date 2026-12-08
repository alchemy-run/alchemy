import { makeFunctionHttpHandler } from "@alchemy.run/aws/Lambda/HttpServer";
import { describe, expect, it } from "@alchemy.run/test";
import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { Scope } from "effect/Scope";
import { TestHttpEffect } from "./HttpServer.fixture";

describe(
  "AWS.Lambda.HttpServer",
  { tags: ["unit", "provider:aws", "provider:aws:lambda", "local"] },
  () => {
    it("maps a Function URL event into HttpServerRequest", async () => {
      const result = asStructuredResult(
        await invoke(
          makeEvent({
            rawPath: "/inspect",
            rawQueryString: "jobId=job-123&trace=1",
            headers: { "x-forwarded-proto": "https", "x-request-id": "req-123" },
            cookies: ["session=abc", "theme=dark"],
            requestContext: {
              http: { method: "GET", path: "/inspect", sourceIp: "203.0.113.42" },
            } as LambdaFunctionURLEvent["requestContext"],
          }),
        ),
      );

      expect(result.statusCode).toBe(200);
      expect(result.headers?.["content-type"]).toContain("application/json");
      expect(JSON.parse(result.body ?? "")).toEqual({
        method: "GET",
        url: "https://example.lambda-url.us-east-1.on.aws/inspect?jobId=job-123&trace=1",
        originalUrl: "https://example.lambda-url.us-east-1.on.aws/inspect?jobId=job-123&trace=1",
        host: "example.lambda-url.us-east-1.on.aws",
        protocol: "https",
        requestId: "req-123",
        remoteAddress: "203.0.113.42",
        query: { jobId: "job-123", trace: "1" },
        cookies: { session: "abc", theme: "dark" },
      });
    });

    it("maps HttpServerResponse into a Function URL result", async () => {
      const result = asStructuredResult(
        await invoke(
          makeEvent({
            rawPath: "/jobs",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: "ship it" }),
            requestContext: {
              http: { method: "POST", path: "/jobs" },
            } as LambdaFunctionURLEvent["requestContext"],
          }),
        ),
      );

      expect(result.statusCode).toBe(201);
      expect(result.headers).toMatchObject({
        "content-type": "application/json",
        "x-handler": "lambda-http",
      });
      expect(result.cookies).toHaveLength(1);
      expect(result.cookies?.[0]).toContain("job-session=created");
      expect(JSON.parse(result.body ?? "")).toEqual({
        method: "POST",
        url: "https://example.lambda-url.us-east-1.on.aws/jobs",
        payload: { content: "ship it" },
      });
      expect(result.body).not.toContain("HttpServerResponse");
    });

    it("base64 encodes binary responses", async () => {
      const result = asStructuredResult(
        await invoke(
          makeEvent({
            rawPath: "/binary",
            requestContext: {
              http: { method: "GET", path: "/binary" },
            } as LambdaFunctionURLEvent["requestContext"],
          }),
        ),
      );

      expect(result.statusCode).toBe(200);
      expect(result.headers?.["content-type"]).toBe("application/octet-stream");
      expect(result.isBase64Encoded).toBe(true);
      expect(Buffer.from(result.body ?? "", "base64").toString("utf8")).toBe("alchemy");
    });

    it("detects an API Gateway v2 HTTP API (payload 2.0) event and maps it like a Function URL event", async () => {
      // Same wire shape as a Function URL event (APIGatewayProxyEventV2), but
      // with an execute-api domain, a real routeKey, and a named apiId.
      const result = asStructuredResult(
        await invoke(
          makeEvent({
            version: "2.0",
            routeKey: "GET /inspect",
            rawPath: "/inspect",
            rawQueryString: "jobId=job-123&trace=1",
            headers: {
              host: "abc123.execute-api.us-west-2.amazonaws.com",
              "x-forwarded-proto": "https",
              "x-request-id": "req-apigw-v2",
            },
            cookies: ["session=abc"],
            requestContext: {
              apiId: "abc123",
              domainName: "abc123.execute-api.us-west-2.amazonaws.com",
              domainPrefix: "abc123",
              routeKey: "GET /inspect",
              stage: "$default",
              http: { method: "GET", path: "/inspect", sourceIp: "203.0.113.99" },
            } as LambdaFunctionURLEvent["requestContext"],
          }),
        ),
      );

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body ?? "")).toEqual({
        method: "GET",
        url: "https://abc123.execute-api.us-west-2.amazonaws.com/inspect?jobId=job-123&trace=1",
        originalUrl:
          "https://abc123.execute-api.us-west-2.amazonaws.com/inspect?jobId=job-123&trace=1",
        host: "abc123.execute-api.us-west-2.amazonaws.com",
        protocol: "https",
        requestId: "req-apigw-v2",
        remoteAddress: "203.0.113.99",
        query: { jobId: "job-123", trace: "1" },
        cookies: { session: "abc" },
      });
    });

    it("keeps the stage prefix in rawPath for named-stage API Gateway v2 events", async () => {
      // On the default execute-api endpoint with a named (non-$default) stage,
      // API Gateway includes the stage in rawPath (e.g. /prod/inspect). We use
      // rawPath as-is — consistent with the v1 branch using event.path as-is —
      // so handlers see the stage-prefixed path.
      const result = asStructuredResult(
        await invoke(
          makeEvent({
            version: "2.0",
            routeKey: "GET /inspect",
            rawPath: "/prod/inspect",
            headers: { host: "abc123.execute-api.us-west-2.amazonaws.com" },
            requestContext: {
              routeKey: "GET /inspect",
              stage: "prod",
              http: { method: "GET", path: "/prod/inspect" },
            } as LambdaFunctionURLEvent["requestContext"],
          }),
        ),
      );

      // Fixture only serves /inspect; the stage-prefixed path 404s, proving the
      // prefix is preserved rather than stripped.
      expect(result.statusCode).toBe(404);
    });

    it("uses shared Http error handling for defects", async () => {
      const result = asStructuredResult(
        await invoke(
          makeEvent({
            rawPath: "/boom",
            requestContext: {
              http: { method: "GET", path: "/boom" },
            } as LambdaFunctionURLEvent["requestContext"],
          }),
          Effect.fail({ message: "Boom" } as any).pipe(Effect.orDie),
        ),
      );

      // Defects render effect's native `causeResponse` fallback — an empty
      // `500` with no body or content-type (the same wire shape effect's own
      // servers produce) — instead of alchemy's former hand-rolled
      // "Internal Server Error" text response. The cause is reported/logged
      // server-side, never echoed to the client.
      expect(result.statusCode).toBe(500);
      expect(result.headers?.["content-type"]).toBeUndefined();
      expect(result.body).toBeUndefined();
    });

    // Middleware such as `HttpRouter.cors` changes the response through a
    // pre-response handler, which only a request root runs (#4079).
    const withPreResponseHeader = <E>(
      handler: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        E,
        HttpServerRequest.HttpServerRequest
      >,
    ) =>
      handler.pipe(
        HttpEffect.withPreResponseHandler((_, response) =>
          Effect.succeed(HttpServerResponse.setHeader(response, "x-pre-response", "applied")),
        ),
      );

    it("runs pre-response handlers on Function URL, ALB and API Gateway responses", async () => {
      const handler = makeFunctionHttpHandler(withPreResponseHeader(TestHttpEffect));
      const events = [
        makeEvent({ rawPath: "/inspect" }),
        {
          httpMethod: "GET",
          path: "/inspect",
          headers: { host: "alb.example.com" },
          body: null,
          isBase64Encoded: false,
          requestContext: { elb: { targetGroupArn: "arn:aws:elasticloadbalancing:tg" } },
        },
        {
          httpMethod: "GET",
          path: "/inspect",
          headers: { host: "abc123.execute-api.us-east-1.amazonaws.com" },
          body: null,
          isBase64Encoded: false,
          requestContext: { resourcePath: "/inspect", stage: "prod" },
        },
      ];
      for (const event of events) {
        const result = (await Effect.runPromise(handler(event)! as Effect.Effect<any>)) as {
          statusCode: number;
          headers?: Record<string, string>;
        };
        expect(result.statusCode).toBe(200);
        expect(result.headers?.["x-pre-response"]).toBe("applied");
      }
    });

    it("runs pre-response handlers on not-found and defect responses", async () => {
      for (const [rawPath, handler, status] of [
        ["/missing", TestHttpEffect, 404],
        ["/boom", Effect.die(new Error("boom")), 500],
      ] as const) {
        const result = asStructuredResult(
          await invoke(makeEvent({ rawPath }), withPreResponseHeader(handler)),
        );
        expect(result.statusCode).toBe(status);
        expect(result.headers?.["x-pre-response"]).toBe("applied");
      }
    });
  },
);

const invoke = async (
  event: LambdaFunctionURLEvent,
  handler: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    any,
    HttpServerRequest.HttpServerRequest | Scope
  > = TestHttpEffect,
): Promise<LambdaFunctionURLResult> => {
  const out = makeFunctionHttpHandler(handler)(event);
  if (!Effect.isEffect(out)) {
    throw new Error("Expected Effect from Function URL handler");
  }
  // Buffered mode (no `responseStream`) always yields a Function URL result.
  return Effect.runPromise(out) as Promise<LambdaFunctionURLResult>;
};

const makeEvent = (overrides: Partial<LambdaFunctionURLEvent> = {}): LambdaFunctionURLEvent => {
  const event: LambdaFunctionURLEvent = {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/",
    rawQueryString: "",
    cookies: undefined,
    headers: { host: "example.lambda-url.us-east-1.on.aws", "x-forwarded-proto": "https" },
    queryStringParameters: undefined,
    requestContext: {
      accountId: "123456789012",
      apiId: "api-id",
      domainName: "example.lambda-url.us-east-1.on.aws",
      domainPrefix: "example",
      http: {
        method: "GET",
        path: "/",
        protocol: "HTTP/1.1",
        sourceIp: "203.0.113.10",
        userAgent: "vitest",
      },
      requestId: "request-id",
      routeKey: "$default",
      stage: "$default",
      time: "09/Mar/2026:00:00:00 +0000",
      timeEpoch: 1741478400000,
    },
    body: undefined,
    pathParameters: undefined,
    isBase64Encoded: false,
    stageVariables: undefined,
  };

  return {
    ...event,
    ...overrides,
    headers: { ...event.headers, ...overrides.headers },
    requestContext: {
      ...event.requestContext,
      ...overrides.requestContext,
      http: { ...event.requestContext.http, ...overrides.requestContext?.http },
    },
  };
};

const asStructuredResult = (
  result: LambdaFunctionURLResult,
): Exclude<LambdaFunctionURLResult, string> => {
  if (typeof result === "string") {
    throw new Error(`Expected a structured Lambda response, got: ${result}`);
  }

  return result;
};
