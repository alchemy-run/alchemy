import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

/** One request within 10 s: its status, a header, and its body as JSON or text. */
const send = (method: "GET" | "POST" | "DELETE", url: string) =>
  HttpClient.execute(HttpClientRequest.make(method)(url)).pipe(
    Effect.flatMap((res) =>
      res.text.pipe(
        Effect.map((text) => {
          let body: any = text;
          try {
            body = JSON.parse(text);
          } catch {}
          return { status: res.status, egressTenant: res.headers["x-egress-tenant"], body };
        }),
      ),
    ),
    Effect.timeout("10 seconds"),
    // For a while after a deploy any request can meet Cloudflare's 404 page:
    // repeat it alone, for up to 90 s.
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      while: (res) => isNotServing(res),
      times: 30,
    }),
  );

type Answer = { status: number; body: unknown };

/** Cloudflare's HTML 404 page: a fresh workers.dev URL isn't served everywhere for a while. */
const isNotServing = (res: Answer): boolean =>
  res.status === 404 &&
  typeof res.body === "string" &&
  res.body.trimStart().startsWith("<!DOCTYPE");

/** A failed dispatch's answer: the platform's 500 with Cloudflare's message. */
const dispatchFailed = (res: Answer, message: string) =>
  res.status === 500 &&
  (res.body as { error?: string })?.error === "DispatchFailed" &&
  String((res.body as { message?: string }).message).startsWith(message);

/** A tenant's first request can fail while its new Worker starts (measured). */
const isStarting = (res: Answer) => dispatchFailed(res, "internal error; reference");

/** Repeat a request every 2 s while it gets the answer `pending` names, `times` more at most. */
const whilePending = <A extends Answer>(
  eff: Effect.Effect<A, unknown, HttpClient.HttpClient>,
  pending: (res: A) => boolean,
  times = 10,
) => eff.pipe(Effect.repeat({ schedule: Schedule.spaced("2 seconds"), while: pending, times }));

test(
  "the platform creates a Worker per tenant from the template, dispatches to it, sees its egress, and deletes it",
  Effect.gen(function* () {
    const { url, templateEtag } = yield* stack;
    const base = url.replace(/\/+$/, "");
    const names = ["acme", "globex"];

    // The platform names tenants: an id outside its convention is refused.
    const refused = yield* send("POST", `${base}/tenants/Not.A.Tenant`);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("InvalidTenant");
    // So is a dispatch to one.
    const unrouted = yield* send("GET", `${base}/t/Not.A.Tenant/`);
    expect(unrouted.status).toBe(400);
    expect(unrouted.body.error).toBe("InvalidTenant");

    for (const name of names) {
      expect((yield* send("DELETE", `${base}/tenants/${name}`)).status).toBe(200);
      const created = yield* send("POST", `${base}/tenants/${name}`);
      expect(created.status).toBe(200);
      // The tenant's Worker carries the template's code: the same etag.
      expect(created.body.tenant).toBe(name);
      // A tenant's Worker is `<stage>-<tenant>`: the listing below maps it back.
      expect(created.body.script).toEndWith(`-${name}`);
      expect(created.body.etag).toBe(templateEtag);
    }

    for (const name of names) {
      // Each tenant counts in its own Durable Object.
      const first = yield* whilePending(send("GET", `${base}/t/${name}/`), isStarting);
      expect(first.status).toBe(200);
      expect(first.body.count).toBe(1);
      // A tenant's fetch() reaches the outbound Worker, tagged with that tenant.
      const egress = yield* send("GET", `${base}/t/${name}/egress`);
      expect(egress.status).toBe(403);
      expect(egress.egressTenant).toBe(name);
    }

    const listed = yield* send("GET", `${base}/tenants`);
    expect([...listed.body].sort()).toEqual([...names].sort());

    for (const name of names) {
      expect((yield* send("DELETE", `${base}/tenants/${name}`)).status).toBe(200);
    }
    // The namespace's listing can still name a Worker straight after its
    // delete (seen in one run), so repeat it while it does, for up to 20 s.
    const remaining = yield* whilePending(
      send("GET", `${base}/tenants`),
      (res) => Array.isArray(res.body) && res.body.length > 0,
    );
    expect(remaining.body).toEqual([]);
    // A name that never had a Worker is a 404.
    expect((yield* send("GET", `${base}/t/never-created/`)).status).toBe(404);
    // A just-deleted one stops serving: its Worker can still answer 200 for up
    // to ~40 s after the delete, then fails with "this worker has been deleted
    // via a force-delete", "Durable Object Namespace was deleted" or "Network
    // connection lost" until the delete reaches the namespace, then 404 (each
    // seen in a run), so wait up to 50 s for it to stop answering 200.
    const gone = yield* whilePending(
      send("GET", `${base}/t/acme/`),
      (res) => res.status === 200,
      25,
    );
    expect(gone).toSatisfy(
      (res) =>
        dispatchFailed(res, "this worker has been deleted via a force-delete") ||
        dispatchFailed(res, "Durable Object Namespace was deleted") ||
        dispatchFailed(res, "Network connection lost") ||
        (res.status === 404 && (res.body as { error?: string })?.error === "no such tenant"),
    );
  }),
  { timeout: 300_000 },
);
