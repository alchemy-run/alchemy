import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { Providers } from "@alchemy.run/cloudflare/Providers";
import { hostNamespaceOf } from "@alchemy.run/cloudflare/Workers/DurableObject";
import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import type { DurableObjectNamespaceWorkerBinding } from "@alchemy.run/cloudflare/Workers/WorkerBinding";
import { LiveWorkerProvider } from "@alchemy.run/cloudflare/Workers/WorkerProvider";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials } from "@distilled.cloud/cloudflare/Credentials";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { inMemoryState, type ResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// Supply the binding rows directly so the real Worker diff can run without
// bundling a script or provisioning a container.
const Script = Resource<Worker>("Cloudflare.Worker");
const Attachment =
  Resource<Resource<"Test.Attachment", {}, { image: string }, { namespaceId: string }>>(
    "Test.Attachment",
  );
const providers = Layer.mergeAll(
  Layer.effect(Providers, Provider.collection([Script])).pipe(Layer.provide(LiveWorkerProvider())),
  Provider.succeed(Attachment, {
    reconcile: () => Effect.die("plan only"),
    delete: () => Effect.die("plan only"),
  }),
).pipe(
  Layer.provideMerge(
    Layer.succeed(
      CloudflareEnvironment,
      Effect.succeed({
        type: "apiToken" as const,
        apiToken: Redacted.make("unused"),
        accountId: "account",
        source: { type: "env" as const },
      }),
    ),
  ),
  Layer.provideMerge(Layer.succeed(Credentials, Effect.die("unexpected credential lookup"))),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("unexpected HTTP request")),
    ),
  ),
);
export const { test: namespaceTest } = Test.make({ providers, state: inMemoryState() });

export const local = { type: "durable_object_namespace", name: "ROOM", className: "Room" } as const;
export const remote = { ...local, name: "CHAT", className: "Chat", scriptName: "other" };
const mixed = [local, remote];
const ids = { Room: "room-id", Chat: "chat-id" };

export const planAttachment = ({
  before = mixed,
  after = before,
  namespaces = ids,
  env,
  preview = false,
  interrupted = false,
  newHost = false,
  fromWorker,
}: {
  before?: DurableObjectNamespaceWorkerBinding[];
  after?: Input<DurableObjectNamespaceWorkerBinding>[];
  namespaces?: Record<string, string>;
  env?: Record<string, { scriptName: string }>;
  preview?: boolean;
  interrupted?: boolean;
  newHost?: boolean;
  fromWorker?: string;
}) =>
  Effect.gen(function* () {
    const props = preview ? { preview: { of: "parent" } } : { name: "worker" };
    const attr = {
      workerId: "0".repeat(32),
      workerName: "worker",
      accountId: "account",
      previewOf: preview ? "parent" : undefined,
      durableObjectNamespaces: namespaces,
      crons: [],
      routes: [],
      urls: [],
    };
    const bindings = (classes: typeof after) => [
      { sid: "classes", data: { bindings: classes, env: { IMAGE: "image" } } },
    ];
    const row = {
      namespace: undefined,
      instanceId: "1".repeat(32),
      providerVersion: 0,
      status: "created" as const,
    };
    const worker = {
      ...row,
      fqn: "Worker",
      logicalId: "Worker",
      resourceType: Script.Type,
      props,
      attr,
      downstream: ["Attachment"],
      bindings: bindings(before),
    } satisfies ResourceState;
    const previousAttachment = {
      ...row,
      fqn: "Attachment",
      logicalId: "Attachment",
      resourceType: Attachment.Type,
      props: {},
      attr: { image: "image" },
      downstream: ["Worker"],
      bindings: [{ sid: "room", data: { namespaceId: "room-id" } }],
    };
    const chat = { ...local, name: "CHAT", className: "Chat" };
    const state = inMemoryState({
      test: {
        test: {
          Worker: interrupted
            ? { ...worker, status: "updating", bindings: bindings(after), old: worker }
            : worker,
          Attachment: previousAttachment,
          ...(fromWorker && {
            Host: {
              ...row,
              fqn: "Host",
              logicalId: "Host",
              resourceType: Script.Type,
              props: { name: fromWorker },
              attr: {
                ...attr,
                workerId: "2".repeat(32),
                workerName: fromWorker,
                durableObjectNamespaces: { Chat: ids.Chat },
              },
              downstream: ["Worker"],
              bindings: [{ sid: "chat", data: { bindings: [chat] } }],
            },
          }),
        },
      },
    });
    const stack = yield* Effect.gen(function* () {
      // A changed cron forces a Worker update before the bundle hash is read.
      const script = yield* Script("Worker", { ...props, env, crons: ["* * * * *"] });
      const attachment = yield* Attachment("Attachment", {});
      let classes = newHost
        ? [local, { ...remote, scriptName: (yield* Attachment("NewHost", {})).image }]
        : after;
      if (fromWorker) {
        // The binding created by Chat.from(Host) has no corresponding env prop.
        const host = yield* Script("Host", { name: fromWorker, crons: ["* * * * *"] });
        yield* host.bind("chat", { bindings: [chat] });
        classes = [
          local,
          {
            ...remote,
            scriptName: host.workerName,
            hostNamespace: hostNamespaceOf(host.workerName, remote.className),
          },
        ];
      }
      yield* script.bind("classes", { bindings: classes, env: { IMAGE: attachment.image } });
      yield* attachment.bind("room", {
        namespaceId: script.durableObjectNamespaces.pipe(Output.map((ids) => ids.Room)),
      });
    }).pipe(Stack.make({ name: "test", providers, state }), Effect.provideService(Stage, "test"));
    const plan = yield* Plan.make(stack).pipe(Effect.provide(stack.services));
    expect(plan.resources.Worker.action).toBe("update");
    return plan.resources.Attachment.action;
  });
