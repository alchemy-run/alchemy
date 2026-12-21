import { expect } from "bun:test";
import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as datasetsApi from "@distilled.cloud/braintrust/datasets";
import * as logsApi from "@distilled.cloud/braintrust/logs";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Braintrust.providers()),
  state: Alchemy.localState(),
});

const { getWhenReady } = Test;

// Out-of-band calls resolve the same Braintrust credentials the deploy uses.
const BraintrustHttp = Layer.mergeAll(
  Braintrust.BraintrustAuth,
  Braintrust.fromAuthProvider(),
  FetchHttpClient.layer,
);

const stack = beforeAll(deploy(Stack), { timeout: 600_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 600_000 });

type Triage = { queue: string; logId: string; recordId: string };

/** The body as JSON, or undefined when it isn't (Cloudflare's own pages). */
const jsonOf = (body: string): { error?: string } | undefined => {
  try {
    return JSON.parse(body) as { error?: string };
  } catch {
    return undefined;
  }
};

// After a deploy, Braintrust takes a few seconds to accept the Worker's new
// token and grants; until then the Worker answers 502 with one of these tags.
const PROPAGATING = new Set(["Unauthorized", "ResourceInaccessible"]);

/**
 * Posts a ticket and returns the Worker's own answer. Retries while a fresh
 * workers.dev URL still answers Cloudflare's 404 page (not JSON), or while the
 * Worker's grants propagate. Any other answer returns at once.
 */
const triage = (url: string, question: unknown) =>
  HttpClient.execute(
    HttpClientRequest.post(`${url}/tickets`).pipe(HttpClientRequest.bodyJsonUnsafe({ question })),
  ).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({ status: response.status, body: jsonOf(text) })),
    ),
    Effect.flatMap((answer) =>
      (answer.status === 404 && answer.body === undefined) ||
      (answer.status === 502 && PROPAGATING.has(answer.body?.error ?? ""))
        ? Effect.fail({ _tag: "NotYet" as const, answer })
        : Effect.succeed(answer),
    ),
    Effect.retry({ schedule: Schedule.spaced("6 seconds"), times: 10 }),
    Effect.catchTag("NotYet", ({ answer }) => Effect.succeed(answer)),
  );

/** Fetches until row `id` shows up: a write takes a few seconds to be readable. */
const readBack = <Event extends { readonly id: string }, E, R>(
  fetch: Effect.Effect<{ readonly events: ReadonlyArray<Event> }, E, R>,
  id: string,
) =>
  fetch.pipe(
    Effect.map((page) => page.events.find((event) => event.id === id)),
    Effect.repeat({
      until: (event) => event !== undefined,
      schedule: Schedule.spaced("6 seconds"),
      times: 10,
    }),
  );

test(
  "rejects a ticket without a question",
  Effect.gen(function* () {
    const { url } = yield* stack;
    yield* getWhenReady(url);
    const answer = yield* triage(url, 42);
    expect(answer).toEqual({ status: 400, body: { error: "question is required" } });
  }),
  { timeout: 120_000 },
);

test(
  "triages a ticket, logs the call and adds it to the dataset",
  Effect.gen(function* () {
    const { url, projectId, datasetId } = yield* stack;
    yield* getWhenReady(url);

    const answer = (question: string) =>
      triage(url, question).pipe(
        Effect.map((answer) => {
          expect(answer.status).toBe(200);
          return answer.body as Triage;
        }),
      );

    const billing = yield* answer("I was charged twice on my last invoice");
    expect(billing.queue).toBe("billing");
    const general = yield* answer("How do I reset my password?");
    expect(general.queue).toBe("general");

    // Both writes are real Braintrust rows, read back with the deployer's key.
    const log = yield* readBack(
      logsApi.fetchProjectLogEvents({ project_id: projectId }).pipe(Effect.provide(BraintrustHttp)),
      billing.logId,
    );
    expect(log?.input).toBe("I was charged twice on my last invoice");
    expect(log?.output).toBe("billing");

    const record = yield* readBack(
      datasetsApi
        .fetchDatasetEvents({ dataset_id: datasetId })
        .pipe(Effect.provide(BraintrustHttp)),
      general.recordId,
    );
    expect(record?.input).toBe("How do I reset my password?");
    expect(record?.expected).toBe("general");
    expect(record?.metadata).toEqual({ logId: general.logId });
  }),
  { timeout: 300_000 },
);
