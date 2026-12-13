import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { expectUrlContains } from "../Utils/Http.ts";
import PropsStack from "./fixtures/entrypoint-props/stack.ts";
import TaggedStack from "./fixtures/tagged-entrypoint/stack.ts";
import Stack from "./fixtures/worker-entrypoint-binding/stack.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

// ctx.props / ctx.exports: an Effect Worker and an async Worker, each with a Durable Object.
const propsStack = beforeAll(deploy(PropsStack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(PropsStack));

// An Effect Worker exporting entrypoints as class tags, and an Effect Worker binding them.
const taggedStack = beforeAll(deploy(TaggedStack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(TaggedStack));

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Cold-start retry — fresh `workers.dev` URLs take a few seconds to start
// answering, capped at 3s so the doubling sleeps can't blow the timeout.
const coldStartRetry = Effect.retry({
  schedule: Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("3 seconds")]),
  times: 30,
});

test(
  "target worker's default entrypoint responds",
  Effect.gen(function* () {
    const { targetUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    const res = yield* client.get(targetUrl).pipe(coldStartRetry);
    expect(yield* res.text).toBe("hello from EntrypointTargetWorker");
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

test(
  "caller reaches the NAMED entrypoint through the binding",
  Effect.gen(function* () {
    const { callerUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    // The default entrypoint has no `greet` — a greeting proves the
    // binding targeted the named `Api` class.
    const res = yield* client.get(`${callerUrl}/greet?name=alice`).pipe(coldStartRetry);
    expect(yield* res.text).toBe("hello alice from Api");
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

test(
  "an Effect worker reaches a NAMED entrypoint through bindWorker(target, { entrypoint })",
  Effect.gen(function* () {
    const { effectCallerUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    // The target's default export has no `greet`: the greeting proves the
    // binding carried `entrypoint: "Api"`.
    const res = yield* client.get(`${effectCallerUrl}/greet?name=carol`).pipe(coldStartRetry);
    expect(yield* res.text).toBe("hello carol from Api");
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

test(
  "an Effect worker binds a second NAMED entrypoint of the same target",
  Effect.gen(function* () {
    const { effectCallerUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    // `Admin` beside `Api`: each entrypoint is its own binding, so neither
    // replaces the other.
    const res = yield* client.get(`${effectCallerUrl}/whoami`).pipe(coldStartRetry);
    expect(yield* res.text).toBe("Admin");
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

test(
  "a worker reaches its own NAMED entrypoint through WorkerEntrypoint(name)",
  Effect.gen(function* () {
    const { targetUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    // A bare `Self` binding would hit the default export, which has no
    // `greet`: the greeting proves the self binding carried `entrypoint`.
    const res = yield* client.get(`${targetUrl}/self-greet?name=bob`).pipe(coldStartRetry);
    expect(yield* res.text).toBe("hello bob from Api");
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

test(
  "a worker reaches its own default export through Workers.Self",
  Effect.gen(function* () {
    const { targetUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    const res = yield* client.get(`${targetUrl}/self-default`).pipe(coldStartRetry);
    expect(yield* res.text).toBe("via self default: hello from EntrypointTargetWorker");
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

// The Cloudflare API's service-binding schema does not carry `props` yet:
// the distilled `workers` service drops the field at encode, so deployed
// bindings deliver no ctx.props. Local dev already delivers them (see
// WorkerEntrypoint.local.test.ts). Flip this on when the distilled patch
// lands.
test.skip(
  "props reach the named entrypoint's ctx.props",
  Effect.gen(function* () {
    const { callerUrl } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

    const res = yield* client.get(`${callerUrl}/props`).pipe(coldStartRetry);
    expect((yield* res.json) as Record<string, unknown>).toEqual({
      tenant: "acme",
    });
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

const TENANT = `props=${JSON.stringify({ tenant: "acme" })}`;

const routes = (variant: "effect" | "async") => [
  { name: "an external request has empty props", path: "/props", expected: "props={}" },
  {
    name: "a Worker handler mints a default entrypoint stub with props",
    path: "/mint",
    expected: `via-worker:${TENANT}`,
  },
  {
    name: "a Durable Object mints a host entrypoint stub with props",
    path: "/mint-do",
    expected: `via-do:${TENANT}`,
  },
  // The Effect Worker's `Api` is a `Cloudflare.WorkerEntrypoint` declaration; the async one's a native class.
  {
    name: "a Worker handler mints a named entrypoint stub with props",
    path: "/mint-named",
    expected: `via-named:${TENANT}`,
  },
  {
    name: "an entrypoint the Worker does not export is unavailable",
    path: "/missing",
    expected: variant === "effect" ? "EntrypointUnavailableError:Missing" : "undefined:Missing",
  },
];

for (const variant of ["effect", "async"] as const) {
  describe(
    `ctx.props and self entrypoint stubs (${variant})`,
    { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
    () => {
      for (const route of routes(variant)) {
        test(
          route.name,
          Effect.gen(function* () {
            const urls = yield* propsStack;
            const url = variant === "effect" ? urls.effectUrl : urls.asyncUrl;
            yield* expectUrlContains(`${url}${route.path}`, route.expected, {
              label: `${variant} ${route.path}`,
            });
          }).pipe(logLevel),
          { timeout: 180_000 },
        );
      }
    },
  );
}

// A plain Worker bound to the Effect Worker's named entrypoint by name.
describe(
  "Effect named entrypoint through a service binding",
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    const routes = [
      {
        name: "an RPC method on the Effect entrypoint answers",
        path: "/greet?name=alice",
        expected: "hello alice from Effect Api",
      },
      {
        name: "the Effect entrypoint calls a Durable Object its init resolved",
        path: "/via-do",
        expected: TENANT,
      },
      {
        name: "the Effect entrypoint's fetch handler answers",
        path: "/fetch",
        expected: "via-fetch:props=",
      },
    ];
    for (const route of routes) {
      test(
        route.name,
        Effect.gen(function* () {
          const { callerUrl } = yield* propsStack;
          yield* expectUrlContains(`${callerUrl}${route.path}`, route.expected, {
            label: `caller ${route.path}`,
          });
        }).pipe(logLevel),
        { timeout: 180_000 },
      );
    }
  },
);

// An Effect Worker binds another Effect Worker's entrypoints with `.from(worker)`.
describe(
  "Effect named entrypoints through Entrypoint.from(worker)",
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    const routes = [
      {
        name: "an entrypoint implemented by a Layer answers",
        path: "/greet?name=bob",
        expected: "hello bob from Gateway",
      },
      {
        name: "the Layer's entrypoint calls a Durable Object it resolved",
        path: "/count",
        expected: /^\d+$/,
      },
      {
        name: "an entrypoint declared with its implementation answers without being yielded",
        path: "/whoami",
        expected: "Admin",
      },
      {
        name: "another Worker's entrypoint receives the props of each call",
        path: "/scoped?tenant=acme",
        expected: "acme",
      },
      {
        name: "an entrypoint implemented by a Layer answers without being yielded",
        path: "/echo?text=hi",
        expected: "echo:hi",
      },
    ];
    for (const route of routes) {
      test(
        route.name,
        Effect.gen(function* () {
          const { callerUrl } = yield* taggedStack;
          const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
          const res = yield* client.get(`${callerUrl}${route.path}`).pipe(coldStartRetry);
          const text = yield* res.text;
          if (typeof route.expected === "string") expect(text).toBe(route.expected);
          else expect(text).toMatch(route.expected);
        }).pipe(logLevel),
        { timeout: 180_000 },
      );
    }

    test(
      "the host Worker calls its own entrypoint with typed props",
      Effect.gen(function* () {
        const { hostUrl } = yield* taggedStack;
        const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
        const res = yield* client.get(`${hostUrl}/self-scoped?tenant=acme`).pipe(coldStartRetry);
        expect(yield* res.text).toBe("via-self:acme");
      }).pipe(logLevel),
      { timeout: 180_000 },
    );

    test(
      "the host Worker calls its own entrypoint through the yielded client",
      Effect.gen(function* () {
        const { hostUrl } = yield* taggedStack;
        const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
        const res = yield* client.get(`${hostUrl}/self-greet`).pipe(coldStartRetry);
        expect(yield* res.text).toBe("via-self:hello self from Gateway");
      }).pipe(logLevel),
      { timeout: 180_000 },
    );
  },
);
