import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareApiLive } from "@alchemy.run/cloudflare/Providers";
import { Remote, Models, subagents } from "@alchemy.run/nanocode";
import { create, socket, type SocketFrame } from "@alchemy.run/nanocode/Client";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import { requestWorker, waitUntilStable } from "../Cloudflare/Utils/WorkerRequest.ts";
import Tools from "./fixtures/AgentTools.ts";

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
    const { runner } = yield* Agent("Assistant", {
      authority,
      mcp: { catalog: authority },
      tools: Tools,
      turnEvents: authority,
      model: Models.claude["claude-haiku-5-5"],
      autoCompactWindowTokens: 200000,
      workspace: {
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
    const gatewayAgent = yield* Agent("GatewayAgent", {
      token,
      provider: "codex",
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      gateway: Cloudflare.AI.Gateway("Gateway"),
    });
    const gateway = yield* Cloudflare.AI.Gateway.ref("Gateway");
    return {
      gatewayId: gateway.gatewayId,
      gatewayRunner: gatewayAgent.runner.workerName,
      url: runner.url.as<string>(),
      accountId: bucket.accountId,
      bucketName: bucket.bucketName,
    };
  }),
);
const deployed = beforeAll(Effect.andThen(destroy(stack), deploy(stack)), { timeout: 120_000 });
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
    const { url, accountId, bucketName } = yield* deployed;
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
    const watcher = socket({
      url,
      session: "one/two",
      token: Redacted.value(token) + ".short",
      onOpen: () => connected.resolve(),
      onFrame: (frame) => {
        if (frame.type === "event") revoked.resolve(false);
      },
      onClose: (event) => {
        connected.reject(new Error("Watcher closed " + event.code + " " + event.reason));
        revoked.resolve(event.code === 1000);
      },
    });
    yield* Effect.gen(function* () {
      yield* Effect.tryPromise(() => connected.promise).pipe(Effect.timeout("12 seconds"));
      yield* Effect.sleep("3 seconds");
      const reply = yield* Effect.callback<SocketFrame, Error>((resume) => {
        const client = socket({
          url,
          session: "one/two",
          token: Redacted.value(token),
          onOpen: () =>
            client.turn({
              request_id: "first",
              prompt: "check-private-tools",
              provider: "claude",
              model: "claude-haiku-5-5",
              claude_orchestration: "direct",
            }),
          onFrame(frame) {
            if (frame.type === "turn" || frame.type === "error") resume(Effect.succeed(frame));
          },
          onClose: (event) =>
            resume(
              Effect.fail(
                new Error(`Agent socket closed before reply ${event.code} ${event.reason}`),
              ),
            ),
        });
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
    expect(Array.isArray(yield* subagents(transport).agents)).toBe(true);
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
    yield* Effect.promise(() => transport.handToken());
    expect(yield* attach(hand!)).toBe(1008);
    const files = yield* r2
      .listObjects({ accountId, bucketName })
      .pipe(Effect.provide(CloudflareApiLive()));
    expect(files.result?.some((file) => file.key?.startsWith("nanocode/test/"))).toBe(true);
    expect(files.result?.some((file) => file.key === "completed/test/first")).toBe(true);
    const credential = (role: string) => Redacted.make(Redacted.value(token) + "." + role);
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
