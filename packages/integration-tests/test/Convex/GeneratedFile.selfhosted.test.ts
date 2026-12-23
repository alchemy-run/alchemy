// A resource makes a file from the deployed functions, and the functions import it.
import * as Convex from "@alchemy.run/convex";
import { push as pushSource } from "@alchemy.run/convex/internal/serverPush";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { isResolved } from "alchemy/Diff";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { codeOne, codeTwo } from "./fixtures/effect-modules/src/generated-file/code.ts";
import { Site } from "./fixtures/effect-modules/src/generated-file/site.ts";
import {
  type SiteBackend,
  containerFor,
  makeSiteBackend,
  options,
  startBackend,
} from "./selfhosted.ts";

const GENERATED = `${import.meta.dirname}/fixtures/effect-modules/src/generated-file/generated`;
const FILE = `${GENERATED}/manifest.js`;
/** What the maker leaves on disk and the app imports, as a site's build does. */
const BUILT = `${GENERATED}/built.js`;
const FINISH_PUSH = "/api/deploy2/finish_push";

const live = (url: string, site: string) =>
  Effect.tryPromise(async () => {
    const code: string | undefined = await new ConvexHttpClient(url)
      .query(anyApi.site!.code!, {})
      .catch(() => undefined);
    const answer = await fetch(site);
    return { code, made: answer.ok ? await answer.text() : undefined };
  });

const told = ({ code, made }: { code: string | undefined; made: string | undefined }) =>
  `${code ?? "(no functions)"} ${made ?? "(no route)"}`;

/** What each run of the maker found live, in order. */
const saw: string[] = [];
/** Set to make the maker fail, as an upload can. */
const maker = { fails: false };

/**
 * Stands for an upload: it needs the pushed functions, and makes a file for
 * them. `pushed` runs it again after each push, as an upload that then marks
 * its version live would.
 */
interface Maker extends Resource<
  "Test.Maker",
  { url: string; site: string; files: string; pushed: string },
  { file?: { revision: string; contents: string } }
> {}
const Maker = Resource<Maker>("Test.Maker");

const makerProvider = () =>
  Provider.effect(
    Maker,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return {
        list: () => Effect.succeed([]),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          return news.files !== olds?.files || news.pushed !== olds?.pushed
            ? ({ action: "update" } as const)
            : undefined;
        }),
        reconcile: Effect.fn(function* ({ news }) {
          const found = yield* live(news.url, news.site).pipe(Effect.orDie);
          saw.push(told(found));
          if (maker.fails) return yield* Effect.die(new Error("The maker failed."));
          yield* fs.makeDirectory(GENERATED, { recursive: true }).pipe(Effect.orDie);
          yield* fs.writeFileString(BUILT, "export const built = true;\n").pipe(Effect.orDie);
          // The app has no route for the file yet: nothing to make it from.
          if (found.made === undefined) return {};
          return {
            file: {
              revision: news.files,
              contents: `export const manifest = "manifest(${news.files})";\n`,
            },
          };
        }),
        delete: () => Effect.void,
      };
    }),
  );

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers(), makerProvider()),
});

/** Forwards to the backend and counts the pushes that commit. */
const countingProxy = (backend: SiteBackend) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const counts = { pushes: 0 };
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: async (request) => {
          const { pathname, search } = new URL(request.url);
          if (pathname === FINISH_PUSH) counts.pushes += 1;
          const headers = new Headers(request.headers);
          headers.delete("host");
          const body = request.method === "GET" ? undefined : await request.arrayBuffer();
          const answer = await fetch(`${backend.url}${pathname}${search}`, {
            method: request.method,
            headers,
            body,
          });
          const answered = new Headers(answer.headers);
          answered.delete("content-encoding");
          answered.delete("content-length");
          return new Response(await answer.arrayBuffer(), {
            status: answer.status,
            headers: answered,
          });
        },
      });
      return { url: `http://127.0.0.1:${server.port}`, counts, server };
    }),
    ({ server }) => Effect.promise(() => server.stop(true)),
  );

/** Runs while the proxy is up: the teardown talks to the backend through it. */
const tearDown = (stack: Test.ScratchStack) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* stack.destroy().pipe(Effect.ignore);
    yield* fs.remove(GENERATED, { recursive: true, force: true }).pipe(Effect.ignore);
  });

/** With another `name`, the same app is one that Alchemy has no record of. */
const app = (
  backend: SiteBackend,
  url: string,
  code: "c1" | "c2",
  files: string,
  name = "generated",
  memo?: { include: string[] },
) =>
  Effect.gen(function* () {
    const container = yield* containerFor("Backend-generated", backend);
    const functions = yield* pushSource(`Functions-${name}`, {
      backend: { url: Output.map(container.id, () => url), adminKey: backend.adminKey },
      functions: [code === "c1" ? codeOne : codeTwo],
      http: Site,
      ...(memo ? { memo } : {}),
    });
    const made = yield* Maker(`Maker-${name}`, {
      url: functions.url,
      site: backend.siteUrl,
      files,
      pushed: functions.hash,
    });
    yield* functions.bind("Manifest", {
      path: FILE,
      placeholder: `export const manifest = "none";\n`,
      revision: files,
      made: made.file,
    });
  });

test.provider(
  "a file that a resource makes from the pushed functions reaches them in one push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fs = yield* FileSystem.FileSystem;
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "generated", backend);
      const proxy = yield* countingProxy(backend);
      yield* Effect.addFinalizer(() => tearDown(stack));

      const deploy = (code: "c1" | "c2", files: string, memo?: { include: string[] }) =>
        Effect.gen(function* () {
          proxy.counts.pushes = 0;
          saw.length = 0;
          yield* stack.deploy(app(backend, proxy.url, code, files, "generated", memo));
          return {
            pushes: proxy.counts.pushes,
            saw: [...saw],
            live: told(yield* live(backend.url, backend.siteUrl)),
          };
        });

      // A new app: the maker finds nothing, the placeholder goes out, and it runs again.
      expect(yield* deploy("c1", "f1")).toEqual({
        pushes: 2,
        saw: ["(no functions) (no route)", "c1 none", "c1 manifest(f1)"],
        live: "c1 manifest(f1)",
      });
      expect(yield* deploy("c1", "f1")).toEqual({ pushes: 0, saw: [], live: "c1 manifest(f1)" });
      // The build takes the file from the binding.
      expect(yield* fs.exists(FILE)).toBe(false);
      // A clean checkout lacks what the maker built: the plan compares files, without a bundle.
      yield* fs.remove(BUILT);
      expect(yield* deploy("c1", "f1")).toEqual({ pushes: 0, saw: [], live: "c1 manifest(f1)" });

      // Only the file changes.
      const site = yield* deploy("c1", "f2");
      expect(site.pushes).toBe(1);
      expect(site.saw[0]).toBe("c1 manifest(f1)");
      expect(site.live).toBe("c1 manifest(f2)");

      // Only the code changes.
      const code = yield* deploy("c2", "f2");
      expect(code.pushes).toBe(1);
      expect(code.live).toBe("c2 manifest(f2)");

      // Both change: the maker runs on the old code, then one push carries both.
      const both = yield* deploy("c1", "f3");
      expect(both.pushes).toBe(1);
      expect(both.saw[0]).toBe("c2 manifest(f2)");
      expect(both.live).toBe("c1 manifest(f3)");

      // The plan compares the folder Alchemy runs from. `memo` adds a file outside it.
      const outside = `${yield* fs.makeTempDirectoryScoped()}/shared.ts`;
      yield* fs.writeFileString(outside, "export const shared = 1;\n");
      const memo = { include: [`${import.meta.dirname}/fixtures/effect-modules/src/**`, outside] };
      yield* deploy("c1", "f3", memo);
      expect((yield* deploy("c1", "f3", memo)).pushes).toBe(0);
      yield* fs.writeFileString(outside, "export const shared = 2;\n");
      expect((yield* deploy("c1", "f3", memo)).pushes).toBe(1);
    }).pipe(Effect.scoped),
  options,
);

test.provider(
  "an app that is already deployed gets a file that a resource makes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "generated", backend);
      const proxy = yield* countingProxy(backend);
      yield* Effect.addFinalizer(() => tearDown(stack));

      // The app as it was: the same functions, no route and no maker.
      yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-generated", backend);
          yield* pushSource("Functions-generated", {
            backend: {
              url: Output.map(container.id, () => proxy.url),
              adminKey: backend.adminKey,
            },
            functions: [codeOne],
          });
        }),
      );
      expect(told(yield* live(backend.url, backend.siteUrl))).toBe("c1 (no route)");

      proxy.counts.pushes = 0;
      saw.length = 0;
      yield* stack.deploy(app(backend, proxy.url, "c1", "f1"));
      expect({
        pushes: proxy.counts.pushes,
        saw: [...saw],
        live: told(yield* live(backend.url, backend.siteUrl)),
      }).toEqual({
        pushes: 2,
        saw: ["c1 (no route)", "c1 none", "c1 manifest(f1)"],
        live: "c1 manifest(f1)",
      });
    }).pipe(Effect.scoped),
  options,
);

test.provider(
  "a live app that Alchemy has no record of keeps its file when the resource fails",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "generated", backend);
      const proxy = yield* countingProxy(backend);
      yield* Effect.addFinalizer(() => tearDown(stack));

      yield* stack.deploy(app(backend, proxy.url, "c1", "f1"));
      expect(told(yield* live(backend.url, backend.siteUrl))).toBe("c1 manifest(f1)");

      const unknown = app(backend, proxy.url, "c2", "f2", "unknown");
      maker.fails = true;
      const failed = yield* stack
        .deploy(unknown)
        .pipe(Effect.ensuring(Effect.sync(() => (maker.fails = false))), Effect.exit);
      expect(Exit.isFailure(failed)).toBe(true);
      expect(told(yield* live(backend.url, backend.siteUrl))).toBe("c1 manifest(f1)");

      // The functions it needs are live: the file is made first, and one push carries it.
      proxy.counts.pushes = 0;
      saw.length = 0;
      yield* stack.deploy(unknown);
      expect({
        pushes: proxy.counts.pushes,
        saw: [...saw],
        live: told(yield* live(backend.url, backend.siteUrl)),
      }).toEqual({
        pushes: 1,
        saw: ["c1 manifest(f1)", "c2 manifest(f2)"],
        live: "c2 manifest(f2)",
      });
    }).pipe(Effect.scoped),
  options,
);
