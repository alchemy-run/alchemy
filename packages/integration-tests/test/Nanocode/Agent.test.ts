import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareApiLive } from "@alchemy.run/cloudflare/Providers";
import { Api, Remote, Models, subagents } from "@alchemy.run/nanocode";
import { create, Relay } from "@alchemy.run/nanocode/Client";
import { Agent, Python } from "@alchemy.run/nanocode/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Alchemy from "alchemy";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { requestWorker, waitUntilStable } from "../Cloudflare/Utils/WorkerRequest.ts";
import Tools from "./fixtures/AgentTools.ts";
import { deployedApi, serving } from "./fixtures/serving.ts";

const token = Redacted.make(crypto.randomUUID());

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeAgent",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker("Model", {
      main: new URL("./fixtures/ModelWorker.ts", import.meta.url).href,
      workersDev: false,
    });
    const bucket = yield* Cloudflare.R2.Bucket("Files", { forceDestroy: true });
    const authority = yield* Cloudflare.Worker("Authority", {
      main: new URL("./fixtures/Authority.ts", import.meta.url).href,
      workersDev: false,
      env: { TOKEN: token, FILES: bucket },
    });
    const python = yield* Python("Python");
    const { runner } = yield* Agent("Assistant", {
      authority,
      mcp: { catalog: authority },
      tools: Tools,
      turnEvents: authority,
      model: Models.claude["claude-haiku-5-5"],
      autoCompactWindowTokens: 200000,
      workspace: {
        python,
        bucket,
        externalThresholdBytes: 1,
        limits: { maxCommands: 100 },
        maxFileBytes: 65536,
      },
      workerLoader: true,
      subagents: { durable: true, concurrency: 2, budgets: true },
      workersDev: true,
      deleteSessions: true,
      egress: { type: "service", worker },
    });
    const probe = yield* Cloudflare.Worker("RecoveryProbe", {
      main: new URL("./fixtures/RecoveryProbe.ts", import.meta.url).href,
      env: { TOKEN: token, TOOLS: yield* Cloudflare.Worker.ref("ConfirmTools") },
    });
    const gatewayAgent = yield* Agent("GatewayAgent", {
      token,
      provider: "codex",
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      gateway: Cloudflare.AI.Gateway("Gateway"),
    });
    const gateway = yield* Cloudflare.AI.Gateway.ref("Gateway");
    const tuned = yield* Agent("Tuned", {
      token,
      model: Models.claude["claude-haiku-5-5"],
      egress: { type: "service", worker },
      workersDev: true,
      runtime: { isolateMemoryBudgetBytes: 1 },
    });
    return {
      tuned: tuned.runner.url.as<string>(),
      probe: probe.url.as<string>(),
      gatewayId: gateway.gatewayId,
      gatewayRunner: gatewayAgent.runner.workerName,
      url: runner.url.as<string>(),
      accountId: bucket.accountId,
      bucketName: bucket.bucketName,
    };
  }),
);
const deployed = beforeAll(
  Effect.andThen(destroy(stack), deploy(stack)).pipe(
    Effect.tap((out) => serving(out.url, out.tuned, out.probe)),
  ),
  { timeout: 180_000 },
);
afterAll(destroy(stack));

test(
  "a gateway declaration supplies the runner's gateway ID and account",
  Effect.gen(function* () {
    const { gatewayId, gatewayRunner, accountId } = yield* deployed;
    const { bindings } = yield* workers
      .getLegacyScriptAndVersionSettings({ accountId, scriptName: gatewayRunner })
      .pipe(Effect.provide(CloudflareApiLive()));
    expect(bindings?.find((b) => b.name === "GATEWAY_ID")).toMatchObject({
      type: "plain_text",
      text: gatewayId,
    });
    expect(bindings?.find((b) => b.name === "WORKERS_AI_ACCOUNT_ID")).toMatchObject({
      type: "plain_text",
      text: accountId,
    });
    expect(bindings?.find((b) => b.name === "AI")).toMatchObject({ type: "ai" });
  }),
  { timeout: 30000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "native agent authenticates sockets and deletes only authorized sessions",
  Effect.gen(function* () {
    const { url, accountId, bucketName, probe } = yield* deployed;
    const session = new URL("/sessions/one%2Ftwo", url).href;
    const remove = HttpClientRequest.delete(session);
    const read = HttpClientRequest.bearerToken(
      HttpClientRequest.get(session + "/turns/first"),
      token,
    );
    yield* waitUntilStable(
      "Nanocode session",
      requestWorker(
        HttpClientRequest.bearerToken(HttpClientRequest.get(session + "/hands"), token),
      ).pipe(Effect.map((response) => response.status === 200)),
      { timeout: "20 seconds" },
    );
    const connected = Promise.withResolvers<void>();
    const revoked = Promise.withResolvers<boolean>();
    const socket = (bearer: string) =>
      new WebSocket(
        Relay.socketUrl("sessions/one%2Ftwo/socket", { base: url }),
        Remote.bearerProtocols(bearer),
      );
    const watcher = socket(Redacted.value(token) + ".short");
    watcher.onopen = () => connected.resolve();
    watcher.onmessage = ({ data }) => {
      if (JSON.parse(data).type === "event") revoked.resolve(false);
    };
    watcher.onclose = ({ code, reason }) => {
      connected.reject(new Error("Watcher closed " + code + " " + reason));
      revoked.resolve(code === 1008);
    };
    yield* Effect.gen(function* () {
      yield* Effect.tryPromise(() => connected.promise).pipe(Effect.timeout("12 seconds"));
      yield* Effect.sleep("3 seconds");
      const reply = yield* Effect.callback<{ type: string }, Error>((resume) => {
        const client = socket(Redacted.value(token));
        client.onopen = () =>
          client.send(
            JSON.stringify({
              type: "turn",
              request_id: "first",
              prompt: "check-private-tools",
              provider: "claude",
              model: "claude-haiku-5-5",
              claude_orchestration: "direct",
            }),
          );
        client.onmessage = ({ data }) => {
          const frame = JSON.parse(data);
          if (frame.type === "turn" || frame.type === "error") resume(Effect.succeed(frame));
        };
        client.onclose = ({ code, reason }) =>
          resume(Effect.fail(new Error(`Agent socket closed before reply ${code} ${reason}`)));
        return Effect.sync(() => client.close());
      }).pipe(Effect.timeout("20 seconds"));
      expect(reply).toMatchObject({ type: "turn", status: 200 });
      expect(yield* Effect.promise(() => revoked.promise).pipe(Effect.timeout("10 seconds"))).toBe(
        true,
      );
    }).pipe(Effect.ensuring(Effect.sync(() => watcher.close())));
    const transport = create({
      url,
      model: () => ({ provider: "claude", model: "claude-haiku-5-5" }),
      headers: () => ({ authorization: "Bearer " + Redacted.value(token) }),
      session: { load: () => ({ id: "one/two" }), save() {} },
    });
    yield* Effect.promise(async () => {
      const file = await transport.files!.upload(new Blob(["attachment"]), "note.txt");
      expect(await (await transport.files!.read(file.path)).text()).toBe("attachment");
      expect(await transport.hands()).toEqual([]);
    });
    yield* Effect.gen(function* () {
      const session = "one/two";
      expect(yield* Api.getTurn({ session, request_id: "first" })).toMatchObject({
        status: "completed",
      });
      expect((yield* Api.listEvents({ session })).events.length).toBeGreaterThan(0);
      expect((yield* Api.listHands({ session })).hands).toEqual([]);
      expect((yield* Api.listSubagents({ session, limit: 1 })).agents).toEqual([]);
      expect((yield* Api.askSideQuestion({ session, question: "Summarize" })).text).toBe(
        "split-ok",
      );
      const bytes = new TextEncoder().encode("shared attachment");
      const file = yield* Api.uploadFile({ session, name: "shared.txt", body: bytes });
      expect(
        yield* Api.getFile({ session, path: file.path }).pipe(
          Effect.flatMap(({ body }) => Stream.mkUint8Array(body)),
        ),
      ).toEqual(bytes);
      expect(
        (yield* Api.listFiles({
          session,
          path: file.path.slice(0, file.path.lastIndexOf("/")),
          list: "1",
        })).entries.some((entry) => entry.name === file.name),
      ).toBe(true);
      expect(
        yield* Effect.promise(async () => (await transport.files!.read(file.path)).text()),
      ).toBe("shared attachment");
    }).pipe(Effect.provide(deployedApi({ baseUrl: url, token })));
    expect(
      Array.isArray(
        yield* subagents(transport).agents.pipe(Effect.provide(RuntimeContext.phantom)),
      ),
    ).toBe(true);
    const attach = (hand: { url: string; token: string }) =>
      Effect.callback<string | number>((resume) => {
        const client = new WebSocket(hand.url, Remote.wireProtocols(hand.token));
        client.binaryType = "arraybuffer";
        const decoder = new Remote.WireDecoder(65536);
        client.onmessage = ({ data }) => {
          for (const frame of decoder.decode(new Uint8Array(data))) resume(Effect.succeed(frame));
        };
        client.onclose = ({ code }) => resume(Effect.succeed(code));
        return Effect.sync(() => client.close());
      }).pipe(Effect.timeout("10 seconds"));
    const hand = yield* Effect.promise(() => transport.hand());
    expect(yield* attach(hand!)).toBe(Remote.handAccepted);
    const rotated = yield* Api.createHandToken({ session: "one/two" }).pipe(
      Effect.provide(deployedApi({ baseUrl: url, token })),
    );
    expect(yield* attach(hand!)).toBe(1008);
    expect(yield* attach({ url: hand!.url, token: Redacted.value(rotated.token) })).toBe(
      Remote.handAccepted,
    );
    const files = yield* r2
      .listObjects({ accountId, bucketName })
      .pipe(Effect.provide(CloudflareApiLive()));
    expect(files.result?.some((file) => file.key?.startsWith("nanocode/test/"))).toBe(true);
    expect(files.result?.some((file) => file.key === "completed/test/first")).toBe(true);
    const credential = (role: string) => Redacted.make(Redacted.value(token) + "." + role);
    const getReceipt = (bearer: Redacted.Redacted<string>) =>
      requestWorker(
        HttpClientRequest.post(session + "/alchemy").pipe(
          HttpClientRequest.bearerToken(bearer),
          HttpClientRequest.bodyJsonUnsafe({ op: "get", name: "receipt" }),
        ),
      );
    expect((yield* getReceipt(credential("reader"))).status).toBe(401);
    expect(
      (yield* requestWorker(
        HttpClientRequest.post(session + "/alchemy").pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe({ op: "put", name: "receipt", value: "invalid" }),
        ),
      )).status,
    ).toBe(400);
    expect(
      (yield* requestWorker(
        HttpClientRequest.bearerToken(
          HttpClientRequest.get(session + "/alchemy"),
          credential("reader"),
        ),
      )).status,
    ).toBe(200);
    expect(yield* (yield* getReceipt(credential("other"))).json).toEqual({
      generation: expect.any(String),
    });
    const receipt = (yield* (yield* getReceipt(token)).json) as { result: string };
    const report = (yield* (yield* requestWorker(read)).json) as { ok: { session_id: string } };
    const recovered = yield* requestWorker(
      HttpClientRequest.post(probe).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.bodyJsonUnsafe({
          id: JSON.parse(receipt.result),
          session: report.ok.session_id,
        }),
      ),
    );
    expect(yield* recovered.json).toEqual({
      receipt: "confirmed-record",
      missing: 204,
      pending: 202,
      rejected: 500,
      stale: 500,
    });
    expect((yield* requestWorker(remove)).status).toBe(401);
    for (const role of ["expired", "reader", "revoked"])
      expect(
        (yield* requestWorker(HttpClientRequest.bearerToken(remove, credential(role)))).status,
      ).toBe(401);
    expect(
      (yield* requestWorker(HttpClientRequest.bearerToken(read, credential("reader")))).status,
    ).toBe(200);
    expect(
      (yield* requestWorker(HttpClientRequest.bearerToken(read, credential("other")))).status,
    ).toBe(404);
    expect(yield* (yield* requestWorker(read)).json).toMatchObject({
      status: "completed",
      ok: { message: "split-ok" },
    });
    expect((yield* requestWorker(HttpClientRequest.bearerToken(remove, token))).status).toBe(204);
    expect((yield* requestWorker(read)).status).toBe(410);
  }),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "the native shell runs Python and the runner exposes child history",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const turn = Effect.fn(function* (session: string) {
      const request_id = session + "-check";
      yield* Api.createTurn({
        session,
        provider: "claude",
        model: "claude-haiku-5-5",
        request_id,
        prompt: "check-" + session + "-runner",
        claude_orchestration: "direct",
      });
      return yield* Api.getTurn({ session, request_id }).pipe(
        Effect.repeat({
          while: ({ status }) => ["queued", "running", "waiting"].includes(status),
          times: 8,
          schedule: Schedule.spaced("1 second"),
        }),
      );
    });
    yield* Effect.gen(function* () {
      expect(yield* turn("python")).toMatchObject({
        status: "completed",
        ok: { message: "python-ok" },
      });
      const session = "child";
      expect(yield* turn(session)).toMatchObject({
        status: "completed",
        ok: { message: "spawned" },
      });
      const { agents } = yield* Api.listSubagents({ session });
      expect(agents).toHaveLength(1);
      const child = { session, agent_id: agents[0].agent_id };
      expect(yield* Api.getSubagent(child)).toMatchObject({
        agent_id: child.agent_id,
        role: "worker",
      });
      expect((yield* Api.listSubagentEvents(child)).events.length).toBeGreaterThan(0);
      yield* Effect.gen(function* () {
        expect((yield* Api.getSubagent(child)).agent_id).toBe(child.agent_id);
        expect((yield* Api.listSubagentEvents(child)).events.length).toBeGreaterThan(0);
      }).pipe(
        Effect.provide(
          deployedApi({ baseUrl: url, token: Redacted.make(Redacted.value(token) + ".reader") }),
        ),
      );
    }).pipe(Effect.provide(deployedApi({ baseUrl: url, token })));
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

const runTurn = Effect.fn(function* (session: string, prompt: string) {
  const request_id = session + "-turn";
  yield* Api.createTurn({
    session,
    provider: "claude",
    model: "claude-haiku-5-5",
    request_id,
    prompt,
    claude_orchestration: "direct",
  });
  return yield* Api.getTurn({ session, request_id }).pipe(
    Effect.repeat({
      while: ({ status }) => ["queued", "running", "waiting"].includes(status),
      times: 8,
      schedule: Schedule.spaced("1 second"),
    }),
  );
});

test(
  "a deleted session's files are gone for the next session on its key",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    yield* Effect.gen(function* () {
      expect(yield* runTurn("files", "check-file-write")).toMatchObject({
        ok: { message: "found" },
      });
      const removed = yield* requestWorker(
        HttpClientRequest.delete(url + "/sessions/files?reuse=1").pipe(
          HttpClientRequest.bearerToken(token),
        ),
      );
      expect(removed.status).toBe(204);
      expect(yield* runTurn("files", "check-file-read")).toMatchObject({
        ok: { message: "missing" },
      });
    }).pipe(Effect.provide(deployedApi({ baseUrl: url, token })));
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "no runner isolate answers from a deleted session",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    // Another isolate than the one that deleted a session can still hold it, so ask many times.
    const emptied = Effect.fn(function* (session: string) {
      const removed = yield* requestWorker(
        HttpClientRequest.delete(`${url}/sessions/${session}?reuse=1`).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      );
      expect(removed.status).toBe(204);
      const events = requestWorker(
        HttpClientRequest.get(`${url}/sessions/${session}/events?after=0`).pipe(
          HttpClientRequest.bearerToken(token),
        ),
      ).pipe(Effect.flatMap((response) => response.text));
      const pages = yield* Effect.replicateEffect(events, 6, { concurrency: 6 });
      expect(pages.filter((page) => page.includes("check-"))).toEqual([]);
    });
    const reuse = Effect.fn(function* (session: string) {
      yield* runTurn(session, "check-file-write");
      yield* emptied(session);
      yield* runTurn(session, "check-file-read");
      const turn = Api.getTurn({ session, request_id: session + "-turn" });
      const reports = yield* Effect.replicateEffect(turn, 6, { concurrency: 6 });
      // An isolate that did not run the turn can still call it running.
      const stale = reports.filter(
        ({ ok }) => (ok as { message?: string } | null)?.message === "found",
      );
      expect(stale).toEqual([]);
    });
    // A question to a subagent opens its session too.
    const ask = Effect.fn(function* (session: string) {
      yield* runTurn(session, "check-child-runner");
      const { agents } = yield* Api.listSubagents({ session });
      const agent_id = agents[0].agent_id;
      yield* Api.askSubagentSideQuestion({ session, agent_id, question: "Done?" });
      yield* emptied(session);
    });
    yield* Effect.forEach(
      Array.from({ length: 24 }, (_, i) => `reused-${i}`),
      (session, i) => (i % 3 ? reuse(session) : ask(session)),
      { concurrency: 8, discard: true },
    ).pipe(Effect.provide(deployedApi({ baseUrl: url, token })));
  }),
  { timeout: 120_000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "MCP tool discovery is reused within an account and repeated for another",
  Effect.gen(function* () {
    const { url, accountId, bucketName } = yield* deployed;
    // A retry must meet accounts whose listing is not cached yet.
    const run = crypto.randomUUID().slice(0, 8);
    const [first, second] = ["tenant-a" + run, "tenant-b" + run];
    const turnAs = (account: string, session: string) =>
      runTurn(session, "check-mcp-discovery").pipe(
        Effect.provide(
          deployedApi({
            baseUrl: url,
            token: Redacted.make(Redacted.value(token) + "." + account),
          }),
        ),
      );
    const discoveries = (account: string) =>
      r2
        .listObjects({ accountId, bucketName, prefix: "mcp/" + account + "/" })
        .pipe(Effect.map((listed) => listed.result?.length ?? 0));
    for (const [account, session] of [
      [first, "mcp-one"],
      [first, "mcp-two"],
      [second, "mcp-one"],
    ])
      expect(yield* turnAs(account, session)).toMatchObject({
        status: "completed",
        ok: { message: "mcp-ok" },
      });
    expect({
      first: yield* discoveries(first),
      second: yield* discoveries(second),
    }).toEqual({ first: 1, second: 1 });
  }).pipe(Effect.provide(CloudflareApiLive())),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "a runtime memory budget reaches the runner and keeps it from starting turns",
  Effect.gen(function* () {
    const { tuned } = yield* deployed;
    yield* waitUntilStable(
      "Tuned runner",
      requestWorker(
        HttpClientRequest.bearerToken(
          HttpClientRequest.get(new URL("/sessions/budget/hands", tuned).href),
          token,
        ),
      ).pipe(Effect.map((response) => response.status === 200)),
      { timeout: "20 seconds" },
    );
    const result = yield* runTurn("budget", "check-budget").pipe(
      Effect.provide(deployedApi({ baseUrl: tuned, token })),
      Effect.result,
    );
    // Admission needs more than one byte, so the SDK never opens a runtime for the turn.
    expect(Result.isSuccess(result) && result.success.status).not.toBe("completed");
  }),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
