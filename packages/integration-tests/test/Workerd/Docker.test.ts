import * as Docker from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { isResourceState, State } from "alchemy/State/State";
import { makeSealingCodec, StateEncryption } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";
import Api from "./fixtures/api.ts";
import BackendLive from "./fixtures/backend-live.ts";
import { Backend } from "./fixtures/backend.ts";
import { Plain } from "./fixtures/plain-bindings.ts";
import { Default, Postgres } from "./fixtures/pool.ts";
import SealedSecret, { SEALED_WORKER_SECRET } from "./fixtures/sealed-secret.ts";
import { Egress, EventSink, TailSink, Traced } from "./fixtures/traced-workers.ts";

const testOptions = { providers: Layer.mergeAll(Docker.providers(), Workerd.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdDocker", import.meta.url);

// The Worker's port is one its pool chose from its name, read from the deploy.
let baseUrl = "";
let backendUrl = "";
let siteUrl = "";
let plainUrl = "";
let tracedUrl = "";

// A Worker with no code of its own: workerd serves the files of a directory.
const Site = Workerd.Worker("Site", { assets: `${import.meta.dirname}/fixtures/public` }).pipe(
  Effect.provide(Default),
);

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

// A Worker and the Durable Object class it hosts, on two workerd nodes of
// the local swarm that form a cluster through a bucket on the same swarm.
describe.skipIf(!!process.env.FAST)(
  "workerd on Docker",
  { tags: ["provider:workerd", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* ensureDockerSwarm;
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const outputs = yield* stack.deploy(
          Effect.gen(function* () {
            const api = yield* Api;
            const backend = yield* Backend;
            const site = yield* Site;
            const plain = yield* Plain;
            yield* TailSink;
            yield* EventSink;
            yield* Postgres;
            yield* Egress;
            const traced = yield* Traced;
            return {
              tracedUrl: traced.url,
              plainUrl: plain.url,
              url: api.url,
              name: api.workerName,
              pool: api.pool,
              backendUrl: backend.url,
              siteUrl: site.url,
            };
            // The Backend's implementation is the Layer its declaration is
            // satisfied by; each Worker names its own pool.
          }).pipe(Effect.provide(BackendLive)),
        );
        expect(outputs.url).toMatch(/^http:\/\/localhost:\d+$/);
        baseUrl = outputs.url;
        backendUrl = outputs.backendUrl;
        siteUrl = outputs.siteUrl;
        plainUrl = outputs.plainUrl;
        tracedUrl = outputs.tracedUrl;
        // The nodes join the cluster, and the swarm starts routing to them.
        yield* getJson(`${baseUrl}/env`).pipe(
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
        );
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 300_000 });

    test(
      "a Worker reads the values in its env",
      Effect.gen(function* () {
        expect(yield* getJson<{ greeting: string }>(`${baseUrl}/env`)).toEqual({
          greeting: "hello",
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "one Durable Object counts the calls every node receives",
      Effect.gen(function* () {
        // The swarm spreads the requests over both nodes; one of them is
        // the object's leader, and the other forwards to it.
        const counts: number[] = [];
        for (let i = 0; i < 12; i++) {
          counts.push((yield* getJson<{ count: number }>(`${baseUrl}/increment/visits`)).count);
        }
        expect(counts).toEqual(Array.from({ length: 12 }, (_, i) => counts[0]! + i));
        expect(yield* getJson<{ count: number }>(`${baseUrl}/count/visits`)).toEqual({
          count: counts[11],
        });
      }),
      { timeout: 120_000 },
    );

    test(
      "each name is an instance of its own",
      Effect.gen(function* () {
        const a = yield* getJson<{ count: number }>(`${baseUrl}/increment/room-a`);
        const b = yield* getJson<{ count: number }>(`${baseUrl}/increment/room-b`);
        expect(a.count).toBe(1);
        expect(b.count).toBe(1);
      }),
      { timeout: 60_000 },
    );

    test(
      "a KV namespace returns what any node wrote",
      Effect.gen(function* () {
        yield* getJson(`${baseUrl}/kv-put/user-42?value=signed-in`);
        // Asked several times, so both nodes answer.
        for (let i = 0; i < 4; i++) {
          expect(yield* getJson<{ value: string }>(`${baseUrl}/kv-get/user-42`)).toEqual({
            value: "signed-in",
          });
        }
      }),
      { timeout: 60_000 },
    );

    test(
      "an R2 bucket returns the object any node stored",
      Effect.gen(function* () {
        expect(yield* getJson<{ size: number }>(`${baseUrl}/r2-put/hello.txt?value=hello`)).toEqual(
          {
            size: 5,
          },
        );
        for (let i = 0; i < 4; i++) {
          expect(yield* getJson<{ value: string }>(`${baseUrl}/r2-get/hello.txt`)).toEqual({
            value: "hello",
          });
        }
        expect(yield* getJson<{ value: null }>(`${baseUrl}/r2-get/missing.txt`)).toEqual({
          value: null,
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "a D1 database is one database for every node",
      Effect.gen(function* () {
        const counts: number[] = [];
        for (const note of ["a", "b", "c", "d"]) {
          counts.push((yield* getJson<{ notes: number }>(`${baseUrl}/d1-add/${note}`)).notes);
        }
        expect(counts).toEqual([1, 2, 3, 4]);
      }),
      { timeout: 60_000 },
    );

    test(
      "a queue delivers what was sent to the Worker that consumes it",
      Effect.gen(function* () {
        const ids = ["job-1", "job-2", "job-3"];
        for (const id of ids) yield* getJson(`${baseUrl}/queue-send/${id}`);
        for (const id of ids) {
          const done = yield* getJson<{ value: string | null }>(`${baseUrl}/kv-get/job:${id}`).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (result) => result.value !== null,
              times: 30,
            }),
          );
          expect(done).toEqual({ value: "done" });
        }
      }),
      { timeout: 90_000 },
    );

    test(
      "a cron runs on its schedule",
      Effect.gen(function* () {
        const last = yield* getJson<{ value: string | null }>(`${baseUrl}/kv-get/cron:last`).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (result) => result.value !== null,
            times: 20,
          }),
        );
        expect(Number(last.value)).toBeGreaterThan(0);
      }),
      { timeout: 150_000 },
    );

    test(
      "a Worker calls another Worker's methods, and gets its typed failures",
      Effect.gen(function* () {
        expect(yield* getJson<{ value: string }>(`${baseUrl}/rpc/sam`)).toEqual({
          value: "hello sam",
        });
        expect(yield* getJson<{ value: string }>(`${baseUrl}/rpc-fail/busy`)).toEqual({
          value: "refused: busy",
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "a Worker sends another Worker a request over its binding",
      Effect.gen(function* () {
        expect(yield* getJson<{ value: string }>(`${baseUrl}/fetch/health`)).toEqual({
          value: "backend saw /health",
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "each Worker of a pool has a port of its own",
      Effect.gen(function* () {
        expect(backendUrl).not.toBe(baseUrl);
        const response = yield* HttpClient.get(`${backendUrl}/direct`);
        expect(yield* response.text).toBe("backend saw /direct");
      }),
      { timeout: 60_000 },
    );

    test(
      "a Durable Object applies its committed migrations before it serves",
      Effect.gen(function* () {
        expect(yield* getJson<{ notes: string[] }>(`${baseUrl}/note/book?text=first`)).toEqual({
          notes: ["first"],
        });
        expect(yield* getJson<{ notes: string[] }>(`${baseUrl}/note/book?text=second`)).toEqual({
          notes: ["first", "second"],
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "a Durable Object holds a WebSocket and answers its messages",
      Effect.gen(function* () {
        const messages = yield* Effect.callback<string[], Error>((resume) => {
          const received: string[] = [];
          const socket = new WebSocket(`${backendUrl.replace("http", "ws")}/socket/room`);
          socket.addEventListener("message", (event) => {
            received.push(String(event.data));
            if (received.length === 1) socket.send("ping");
            if (received.length === 2) {
              socket.close();
              resume(Effect.succeed(received));
            }
          });
          socket.addEventListener("error", () => resume(Effect.fail(new Error("socket failed"))));
          return Effect.sync(() => socket.close());
        });
        expect(messages).toEqual(["welcome", "echo ping"]);
      }),
      { timeout: 60_000 },
    );

    test(
      "a rate limit refuses a key that is over it",
      Effect.gen(function* () {
        // Each node counts for itself, so a key is refused once every node has
        // counted it past the limit: at most 3 for each of the 2 nodes.
        const outcomes: boolean[] = [];
        for (let i = 0; i < 12; i++) {
          outcomes.push((yield* getJson<{ success: boolean }>(`${baseUrl}/limit/caller`)).success);
        }
        const admitted = outcomes.filter(Boolean).length;
        expect(admitted).toBeGreaterThanOrEqual(3);
        expect(admitted).toBeLessThanOrEqual(6);
        expect(outcomes.at(-1)).toBe(false);
      }),
      { timeout: 60_000 },
    );

    test(
      "a Worker loads code at runtime and calls it",
      Effect.gen(function* () {
        expect(yield* getJson<{ value: string }>(`${baseUrl}/load/hi`)).toEqual({
          value: "loaded says hi",
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "a Worker with only assets serves its files",
      Effect.gen(function* () {
        const response = yield* HttpClient.get(`${siteUrl}/hello.txt`);
        expect(response.status).toBe(200);
        expect((yield* response.text).trim()).toBe("hello from a file");
      }),
      { timeout: 60_000 },
    );

    test(
      "a Worker written without Effect reads its bindings and hosts its own class",
      Effect.gen(function* () {
        const first = yield* getJson<{ note: string; tally: number }>(plainUrl);
        expect(first.note).toBe("from a plain Worker");
        const second = yield* getJson<{ note: string; tally: number }>(plainUrl);
        expect(second.tally).toBe(first.tally + 1);
      }),
      { timeout: 60_000 },
    );

    test(
      "a Worker's outbound requests go to the Worker it names, and its events to its Tail Worker",
      Effect.gen(function* () {
        const response = yield* HttpClient.get(tracedUrl);
        expect(response.status).toBe(200);
        // The request never left the pool: the outbound Worker answered it.
        expect(yield* response.text).toBe("egress saw example.invalid");
        // The Tail Worker is handed each invocation once it ends, which on a
        // cluster that has just started can take most of a minute.
        const logged = yield* HttpClient.get(tracedUrl).pipe(
          Effect.andThen(getJson<{ value: string | null }>(`${baseUrl}/kv-get/tail-last`)),
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (entry) => entry.value !== null,
            times: 90,
          }),
        );
        expect(logged.value).toContain("ok");
      }),
      { timeout: 150_000 },
    );

    test(
      "a native Workflow runs its steps, sleeps durably and waits for an event",
      Effect.gen(function* () {
        const id = `order-${crypto.randomUUID().slice(0, 8)}`;
        expect(yield* getJson<{ id: string }>(`${baseUrl}/order-start/${id}`)).toEqual({ id });
        // It finishes its first step, sleeps, then waits for the approval.
        const status = (wanted: string) =>
          getJson<{ status: string; output?: unknown }>(`${baseUrl}/order-status/${id}`).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (current) => current.status === wanted,
              times: 40,
            }),
          );
        expect((yield* status("waiting")).status).toBe("waiting");
        yield* getJson(`${baseUrl}/order-approve/${id}`);
        expect(yield* status("complete")).toMatchObject({
          status: "complete",
          output: { charged: `charged ${id}`, approvedBy: "sam" },
        });
      }),
      { timeout: 120_000 },
    );

    test(
      "a Worker signs with a key it can't read",
      Effect.gen(function* () {
        const signed = yield* getJson<{ signature: string; extractable: boolean }>(
          `${baseUrl}/sign/hello`,
        );
        // HMAC-SHA256 of "hello" under the fixture's key, computed here.
        const key = yield* Effect.promise(() =>
          crypto.subtle.importKey(
            "raw",
            Uint8Array.from({ length: 32 }, (_, i) => i),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign"],
          ),
        );
        const expected = yield* Effect.promise(() =>
          crypto.subtle.sign("HMAC", key, new TextEncoder().encode("hello")),
        );
        expect(signed).toEqual({
          signature: Buffer.from(expected).toString("hex"),
          extractable: false,
        });
      }),
      { timeout: 60_000 },
    );

    test(
      "a memory cache computes a value once for each instance",
      Effect.gen(function* () {
        const key = `k-${crypto.randomUUID().slice(0, 8)}`;
        const values = new Set<string>();
        for (let i = 0; i < 12; i++) {
          values.add((yield* getJson<{ value: string }>(`${baseUrl}/cached/${key}`)).value);
        }
        // Two nodes, each with a cache of its own: at most one value from each.
        expect(values.size).toBeGreaterThanOrEqual(1);
        expect(values.size).toBeLessThanOrEqual(2);
      }),
      { timeout: 60_000 },
    );

    test(
      "a Worker's module imports WebAssembly",
      Effect.gen(function* () {
        expect(yield* getJson<{ sum: number }>(`${plainUrl}/wasm`)).toEqual({ sum: 42 });
      }),
      { timeout: 60_000 },
    );

    test(
      "a Durable Object runs a facet with storage of its own",
      Effect.gen(function* () {
        const first = yield* getJson<{ note: number }>(`${plainUrl}/facet`);
        const second = yield* getJson<{ note: number }>(`${plainUrl}/facet`);
        expect(second.note).toBe(first.note + 1);
      }),
      { timeout: 60_000 },
    );

    test(
      "an Analytics Engine data point is forwarded to the Worker the binding names",
      Effect.gen(function* () {
        const logged = yield* getJson(`${baseUrl}/ae-write/page_view`).pipe(
          Effect.andThen(getJson<{ value: string | null }>(`${baseUrl}/kv-get/ae-last`)),
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (entry) => entry.value !== null,
            times: 60,
          }),
        );
        expect(logged.value).toBe("POST body");
      }),
      { timeout: 120_000 },
    );

    test(
      "a Hyperdrive binding reaches the database, with its password from the pool's secrets",
      Effect.gen(function* () {
        const reached = yield* getJson<{
          answer: string;
          user: string;
          database: string;
          hasPassword: boolean;
        }>(`${baseUrl}/hyperdrive`).pipe(
          // The database's service starts beside the pool's.
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
        );
        expect(reached).toEqual({
          answer: "N",
          user: "postgres",
          database: "postgres",
          hasPassword: true,
        });
      }),
      { timeout: 120_000 },
    );
  },
);

// #4703: SwarmPool unwrapped the nodes' secrets into Docker.Service's
// environment, so the service's state record held them in plain text.
describe.skipIf(!!process.env.FAST)(
  "workerd on Docker: secrets in state",
  { tags: ["provider:workerd", "provider:docker", "local"] },
  () => {
    test.provider(
      "the pool's service keeps the Worker's secret and the store's secret key sealed in state",
      (stack) =>
        Effect.gen(function* () {
          yield* ensureDockerSwarm;
          yield* stack.destroy();

          const worker = yield* stack.deploy(
            Effect.gen(function* () {
              return yield* SealedSecret;
            }),
          );

          // The running Worker receives the secret's value.
          const received = yield* getJson<{ matches: boolean }>(`${worker.url}/secret`).pipe(
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
          );
          expect(received).toEqual({ matches: true });

          // The state row of the pool's Docker.Service.
          const at = { stack: stack.name, stage: stack.stage };
          const found = yield* Effect.gen(function* () {
            const state = yield* yield* State;
            for (const fqn of yield* state.list(at)) {
              const row = yield* state.get({ ...at, fqn });
              if (
                isResourceState(row) &&
                row.resourceType === "Docker.Service" &&
                row.props?.environment?.WORKERD_CLUSTER_DISCOVER !== undefined
              ) {
                return { fqn, row };
              }
            }
            return undefined;
          }).pipe(Effect.provide(stack.state));
          expect(found).toBeDefined();
          const { row } = found!;
          const environment: Record<string, unknown> = row.props?.environment;
          const workerSecret = environment.WORKERD_SECRET_SEALED_API_KEY;
          const storeSecret = environment.AWS_SECRET_ACCESS_KEY;
          expect(workerSecret).toBeDefined();
          expect(storeSecret).toBeDefined();

          const sealed = yield* Effect.gen(function* () {
            return yield* makeSealingCodec(yield* StateEncryption).encode(at, row);
          }).pipe(
            Effect.provide(passphraseEncryption({ passphrase: Redacted.make("test-passphrase") })),
          );
          const plain = (value: unknown) =>
            Redacted.isRedacted(value)
              ? String(Redacted.value(value as Redacted.Redacted<string>))
              : String(value);

          // Booleans, so a failure never prints a secret.
          expect(Redacted.isRedacted(workerSecret)).toBe(true);
          expect(Redacted.isRedacted(storeSecret)).toBe(true);
          expect(sealed.includes(SEALED_WORKER_SECRET)).toBe(false);
          expect(sealed.includes(plain(storeSecret))).toBe(false);
          // A value that isn't a secret stays readable.
          expect(sealed).toContain("WORKERD_CLUSTER_DISCOVER");

          yield* stack.destroy();
        }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.ignore))),
      { timeout: 600_000 },
    );
  },
);
