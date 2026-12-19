import { fileURLToPath } from "node:url";
import { FlociFunctionProvider } from "@alchemy.run/aws/Lambda/FlociFunctionProvider";
import { Function, type FunctionProps } from "@alchemy.run/aws/Lambda/Function";
import { makeFunctionBundler } from "@alchemy.run/aws/Lambda/FunctionBundle";
import { DockerLive } from "@alchemy.run/docker/Docker";
import { expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import { Provider } from "alchemy/Provider";
import { Stack } from "alchemy/Stack";
import { unzipFiles } from "alchemy/Util/zip";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

it.live(
  "floci restarts a Lambda watcher without redeploying only when inputs and code match",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const main = `${dir}/index.mjs`;
      yield* fs.writeFileString(main, "export const handler = () => 1");
      const { identityHash } = yield* (yield* makeFunctionBundler).prebuiltCode(main);
      const started = yield* Deferred.make<void>();
      const stop = yield* Deferred.make<void>();
      const swapped = yield* Deferred.make<void>();
      let sha: string | undefined = "deployed";
      const requests: string[] = [];
      const fetch = (async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.hostname).toBe("localhost");
        if (url.pathname.startsWith("/_floci/")) return new Response("");
        requests.push(`${init?.method} ${url.pathname}`);
        // The full reconcile starts with IAM GetRole. Stop it at that boundary.
        if (init?.method === "POST") {
          return new Response(
            "<ErrorResponse><Error><Code>AccessDenied</Code><Message>IAM probe</Message></Error></ErrorResponse>",
            { status: 403 },
          );
        }
        if (url.pathname === "/") {
          return new Response(
            "<ListAllMyBucketsResult><Buckets><Bucket><Name>assets</Name></Bucket></Buckets></ListAllMyBucketsResult>",
          );
        }
        if (url.searchParams.has("tagging")) {
          return new Response(
            "<Tagging><TagSet><Tag><Key>alchemy::assets-bucket</Key><Value>true</Value></Tag></TagSet></Tagging>",
          );
        }
        if (init?.method === "PUT") {
          if (url.pathname.endsWith("/code")) {
            Deferred.doneUnsafe(swapped, Effect.void);
            return Response.json({});
          }
          return new Response("");
        }
        return sha === undefined
          ? Response.json(
              { __type: "ResourceNotFoundException", message: "gone" },
              { status: 404, headers: { "x-amzn-errortype": "ResourceNotFoundException" } },
            )
          : Response.json({ Configuration: { FunctionName: "fn", CodeSha256: sha } });
      }) as typeof globalThis.fetch;
      const services = Layer.mergeAll(
        Layer.succeed(Stack, {
          name: "test",
          stage: "dev",
          resources: {},
          bindings: {},
          actions: {},
        }),
        Layer.sync(ArtifactStore, createArtifactStore),
        Layer.succeed(AlchemyContext, { dotAlchemy: dir, dev: true, adopt: false }),
        FetchHttpClient.layer,
        Layer.succeed(FetchHttpClient.Fetch, fetch),
        ConfigProvider.layer(ConfigProvider.fromUnknown({ ALCHEMY_FLOCI_EXTERNAL: "1" })),
        Layer.succeed(FileSystem.FileSystem, {
          ...fs,
          watch: () =>
            Stream.fromEffect(
              Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(stop))),
            ).pipe(Stream.drain),
        }),
        DockerLive,
      );
      yield* Effect.gen(function* () {
        const provider = yield* Provider<Function>(Function.Type);
        const news = { main, bundle: false } as const;
        const output = {
          functionName: "fn",
          functionArn: "arn",
          qualifiedArn: "arn",
          functionUrl: undefined,
          roleName: "role",
          roleArn: "roleArn",
          code: { hash: identityHash },
          codeSha256: "deployed",
        };
        const input = {
          id: "Fn",
          fqn: "Fn",
          instanceId: "instance",
          news,
          olds: news,
          output,
          oldBindings: [],
          newBindings: [],
        };
        const diff = provider.diff!;
        expect(yield* diff({ ...input, news: { ...news, functionName: "changed" } })).toMatchObject(
          { action: "replace" },
        );
        const session = { note: () => Effect.void };
        const bindings = [{ sid: "env", data: { env: { KEY: "value" } } }];
        const unchanged = { ...input, oldBindings: bindings, newBindings: bindings };
        const reconcile = () => provider.reconcile({ ...input, bindings, session });
        const getFunction = "GET /2015-03-31/functions/fn";
        const expectFullReconcile = Effect.fn(function* (
          proposed: { news: FunctionProps; olds: FunctionProps; output: Function["Attributes"] },
          probe = false,
          resolvedBindings: typeof bindings = [],
        ) {
          const exit = yield* Effect.exit(
            provider.reconcile({ ...input, ...proposed, bindings: resolvedBindings, session }),
          );
          expect(exit._tag).toBe("Failure");
          expect(requests.splice(0)).toEqual(probe ? [getFunction, "POST /"] : ["POST /"]);
        });

        // A forced plan must discard any earlier hint for this same instance.
        yield* diff(unchanged);
        expect(yield* diff({ ...unchanged, force: true })).toEqual({ action: "update" });
        yield* expectFullReconcile(unchanged, false, bindings);
        expect(yield* Deferred.isDone(started)).toBe(false);

        const changed = { ...input, news: { ...news, memorySize: 512 } };
        expect(yield* diff(changed)).toEqual({ action: "update" });
        yield* expectFullReconcile(changed);
        // A subsequent binding removal must invalidate an earlier unchanged diff.
        yield* diff(input);
        expect(yield* diff({ ...input, oldBindings: bindings })).toEqual({ action: "update" });
        yield* expectFullReconcile(input);
        const unknownCode = { ...input, output: { ...output, codeSha256: undefined } };
        expect(yield* diff(unknownCode)).toEqual({ action: "update" });
        yield* expectFullReconcile(unknownCode);
        const image = {
          architecture: "x86_64" as const,
          image: { uri: "123456789012.dkr.ecr.us-east-1.amazonaws.com/repo:latest" },
        };
        const container = { ...input, news: image, olds: image };
        expect(yield* diff(container)).toEqual({ action: "update" });
        yield* expectFullReconcile(container);
        // A reconcile without a matching plan cannot prove the bindings are unchanged.
        yield* expectFullReconcile(input);
        const bundled = { ...input, news: { main }, olds: { main } };
        for (sha of [undefined, "drifted"]) {
          expect(yield* diff(bundled)).toEqual({ action: "update" });
          expect(requests).toEqual([]);
          yield* expectFullReconcile(bundled, true);
        }
        sha = "deployed";
        expect(yield* diff(unchanged)).toEqual({ action: "update" });
        expect(yield* Deferred.isDone(started)).toBe(false);
        expect(requests).toEqual([]);
        expect(yield* reconcile()).toEqual(output);
        yield* Deferred.await(started).pipe(Effect.timeout("3 seconds"));
        expect(yield* diff(unchanged)).toEqual({ action: "noop" });
        expect(requests.splice(0)).toEqual([getFunction]);
        // A forced reconcile after a warm noop must still reach the live provider.
        yield* expectFullReconcile(unchanged, false, bindings);

        // End the loop, edit the prebuilt directory offline, then resume.
        yield* Deferred.succeed(stop, undefined);
        const restart = yield* diff(unchanged).pipe(
          Effect.repeat({
            while: (decision) => decision?.action === "noop",
            schedule: Schedule.spaced("10 millis"),
            times: 5,
          }),
        );
        expect(restart).toEqual({ action: "update" });
        expect(requests).toEqual([]);
        yield* fs.writeFileString(main, "export const handler = () => 2");
        yield* reconcile();
        yield* Deferred.await(swapped).pipe(Effect.timeout("3 seconds"));
        expect(requests.filter((r) => r.startsWith("PUT"))).toEqual([
          "PUT /assets/lambda/dev/fn.zip",
          "PUT /2015-03-31/functions/fn/code",
        ]);
      }).pipe(Effect.provide(FlociFunctionProvider().pipe(Layer.provide(services))));
    }).pipe(Effect.provide(NodeServices.layer)),
  { tags: ["unit", "local"] },
);

it.live(
  "a dev watcher's bundler installs build.install packages once across code edits",
  () =>
    Effect.gen(function* () {
      // Two builds with the same install inputs, like two hot swaps of one
      // watcher: only the bundle changes, so the second build must not run npm (#3566).
      let npmRuns = 0;
      const spawner = yield* ChildProcessSpawner;
      const counting = ChildProcessSpawner.of({
        ...spawner,
        spawn: (command) => {
          if (command._tag === "StandardCommand" && command.command === "npm") npmRuns++;
          return spawner.spawn(command);
        },
      });
      const { bundleCode } = yield* makeFunctionBundler;
      const build = Effect.fn(
        function* (file: string) {
          const { identityHash, buildArchive } = yield* bundleCode("Fn", {
            main: fileURLToPath(new URL(file, import.meta.url)),
            handler: "handler",
            isExternal: true,
            build: { install: ["uuid"] },
          });
          const files = yield* unzipFiles((yield* buildArchive).archive);
          expect(files["node_modules/uuid/package.json"]).toBeDefined();
          return identityHash;
        },
        Effect.provideService(ChildProcessSpawner, counting),
      );
      const first = yield* build("./external-package-handler.ts");
      const installRuns = npmRuns;
      expect(installRuns).toBeGreaterThan(0);
      const second = yield* build("./async-handler.ts");
      expect(second).not.toBe(first);
      expect(npmRuns).toBe(installRuns);
    }).pipe(Effect.provide(NodeServices.layer)),
  { tags: ["local"], timeout: 120_000 },
);
