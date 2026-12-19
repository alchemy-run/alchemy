import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import { fxName, fxSecretName, NodeImage } from "../bindings/resources.ts";
import { Booting } from "./resources.ts";

/** Milliseconds an effect takes, with its result. */
const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    const value = yield* effect;
    return { value, ms: (yield* Clock.currentTimeMillis) - start };
  });

/**
 * A deployed host that drives runtime sandbox lifecycles over `CreateSandbox`,
 * one scenario per behavior. Every sandbox a scenario creates is deleted when
 * the scenario ends, pass or fail.
 */
export default class LifecycleHost extends Daytona.Sandbox<LifecycleHost>()(
  "LifecycleHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const plain = yield* Daytona.CreateSandbox(NodeImage, { prefix: "alchemy-fx-" });
    const booting = yield* Daytona.CreateSandbox(Booting, { prefix: "alchemy-fx-" });
    const secrets = yield* Daytona.CreateSecret({ prefix: "ALCHEMY_FX_" });

    /** A sandbox from `client` that is deleted when the request's scope closes. */
    const scoped = <S extends { readonly sandboxId: string }, E, R>(
      client: { delete(id: string): Effect.Effect<void, unknown, R> },
      create: Effect.Effect<S, E, R>,
    ) => Effect.acquireRelease(create, (s) => client.delete(s.sandboxId).pipe(Effect.ignore));

    const waitStatus = (box: Daytona.ScopedDaytonaSandbox, status: string) =>
      box.getSandbox({ wait: status, timeout_ms: 60_000 }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (s) => s.status === status,
          times: 30,
        }),
      );

    const boots = (box: Daytona.ScopedDaytonaSandbox) =>
      box
        .exec("cat /var/tmp/boots 2>/dev/null | wc -l")
        .pipe(Effect.map((r) => Number(r.stdout.trim())));

    /** What a sandbox is running, for a scenario that didn't go as expected. */
    const inspect = (box: Daytona.ScopedDaytonaSandbox) =>
      Effect.all({
        processes: box.exec("ps -eo pid,args").pipe(Effect.map((r) => r.stdout.trim())),
        ports: box.ports.listPorts({}).pipe(Effect.map((r) => r.ports)),
        logs: box.getSandboxLogs({}),
      }).pipe(Effect.catch((e) => Effect.succeed({ error: String(e) })));

    const readyOn = (box: Daytona.ScopedDaytonaSandbox, port: number) =>
      box.waitUntilReady({ port }, { timeout: "1 minute" }).pipe(
        Effect.as(true),
        Effect.catchTag("Daytona.SandboxNotReady", () => Effect.succeed(false)),
      );

    const scenarios: Record<
      string,
      Effect.Effect<object, unknown, Scope.Scope | RuntimeContext>
    > = {
      // Two concurrent callers converge on one sandbox; a stopped one is started again.
      "get-or-create": Effect.gen(function* () {
        const name = fxName(stage, "dev-user");
        const input = {
          persistent: true,
          labels: { user: "fx" },
          lifecyclePolicy: {
            idleTimeout: "15 minutes",
            onIdleTimeout: "stop",
            timeout: "1 hour",
            onTimeout: "delete",
          },
        } as const;
        // Each caller registers its own cleanup, so a sandbox is deleted even
        // when the other call fails.
        const owned = (sandbox: Daytona.ScopedDaytonaSandbox) =>
          Effect.addFinalizer(() => plain.delete(sandbox.sandboxId).pipe(Effect.ignore)).pipe(
            Effect.as(sandbox),
          );
        const [a, b] = yield* Effect.all(
          [
            plain.getOrCreate(name, input).pipe(Effect.flatMap(owned)),
            plain.getOrCreate(name, input).pipe(Effect.flatMap(owned)),
          ],
          { concurrency: 2 },
        );
        const found = yield* plain.search({ labels: { user: "fx", name } }).pipe(
          Effect.map((page) => page.sandboxes.some((s) => s.id === a.sandboxId)),
          Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (ok) => ok, times: 15 }),
        );
        // `find` uses getOrCreate's lookup without starting anything. Search
        // lags a create by a few seconds, like `found` above, and the status
        // field can read `pending` for a moment after the sandbox runs.
        const foundRunning = yield* plain.find(name).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (f) => f?.status === "running",
            times: 15,
          }),
        );
        const missing = yield* plain.find(fxName(stage, "dev-nobody"));
        yield* a.stopSandbox();
        yield* waitStatus(a, "stopped");
        const foundStopped = yield* plain.find(name);
        const again = yield* timed(plain.getOrCreate(name, input));
        // Daytona's status field can lag the sandbox itself, so check that it runs commands.
        const works = yield* again.value
          .exec("echo ok")
          .pipe(Effect.map((r) => r.stdout.trim() === "ok"));
        return {
          same: a.sandboxId === b.sandboxId,
          found,
          findRunning:
            foundRunning?.sandbox.sandboxId === a.sandboxId ? foundRunning.status : "other",
          findStopped:
            foundStopped?.sandbox.sandboxId === a.sandboxId ? foundStopped.status : "other",
          findMissing: missing === undefined,
          restartedSame: again.value.sandboxId === a.sandboxId,
          restartedWorks: works,
          startMs: again.ms,
        };
      }),
      // Does the image's entrypoint run again after stop and start?
      entrypoint: Effect.gen(function* () {
        const box = yield* scoped(booting, booting.create({ persistent: true }));
        const readyFirst = yield* readyOn(box, 3000);
        const before = yield* boots(box);
        const firstBoot = readyFirst ? undefined : yield* inspect(box);
        yield* box.stopSandbox();
        yield* waitStatus(box, "stopped");
        yield* box.startSandbox();
        yield* booting.waitUntilRunning(box.sandboxId);
        const ready = yield* readyOn(box, 3000);
        const after = yield* boots(box);
        return { before, after, ready: readyFirst && ready, firstBoot };
      }),
      // A secret reaches only its allowed hosts; the sandbox sees a placeholder.
      secret: Effect.gen(function* () {
        // Its own name: the bindings suite probes `fxSecretName(stage)` concurrently.
        const name = `${fxSecretName(stage)}_LIFECYCLE`;
        const value = `fx-${stage}-value`;
        yield* secrets.set({
          name,
          value: Redacted.make(value),
          allowedDomains: ["httpbin.org"],
        });
        yield* Effect.addFinalizer(() => secrets.delete(name).pipe(Effect.ignore));
        const box = yield* scoped(
          plain,
          plain.create({
            persistent: true,
            secrets: { [name]: name },
            networkPolicy: { allowDomains: ["httpbin.org"] },
          }),
        );
        // The proxy swaps the placeholder only in HTTPS request headers, and scrubs
        // the value from responses, so an echo can't show it. httpbin's
        // basic-auth endpoint answers 200 only when the password it received is
        // the real value (the proxy decodes Basic credentials before swapping).
        const probe = Effect.gen(function* () {
          const env = yield* box.exec(
            `node -e "console.log(JSON.stringify([process.env.${name} ?? '', process.env.NODE_EXTRA_CA_CERTS ?? '', process.env.SSL_CERT_FILE ?? '']))"`,
          );
          const [seen = "", caCerts = "", sslCertFile = ""] = JSON.parse(
            env.stdout.trim() || "[]",
          ) as string[];
          const sent = yield* box.exec(
            `node -e "fetch('https://httpbin.org/basic-auth/fx/${value}', { headers: { authorization: 'Basic ' + Buffer.from('fx:' + process.env.${name}).toString('base64') } }).then((r) => console.log(r.status), (e) => console.log('error', String(e)))"`,
          );
          return {
            placeholder: seen.length > 0 && seen !== value,
            delivered: sent.stdout.trim() === "200",
            caCerts: caCerts.length > 0,
            sslCertFile: sslCertFile.length > 0,
            sentOutput: `${sent.stdout}${sent.stderr}`.slice(0, 300),
          };
        });
        const first = yield* probe;
        // The secret, and the proxy's CA settings, must survive a stop and start.
        yield* box.stopSandbox();
        yield* waitStatus(box, "stopped");
        yield* box.startSandbox();
        yield* plain.waitUntilRunning(box.sandboxId);
        const afterRestart = yield* probe;
        const blocked = yield* box.exec(
          `node -e "fetch('https://example.com').then(() => console.log('open'), () => console.log('blocked'))"`,
        );
        // Delete the sandbox, then the secret it used: Daytona can refuse to
        // delete a secret while a sandbox using it is still going away.
        yield* plain.delete(box.sandboxId);
        const secretDeleted = yield* secrets.delete(name).pipe(
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
          Effect.as("deleted"),
          Effect.catch((e) => Effect.succeed(String(e))),
        );
        return {
          ...first,
          afterRestart,
          otherHostBlocked: blocked.stdout.trim() === "blocked",
          secretDeleted,
          secretGone: (yield* secrets.get(name)) === undefined,
        };
      }),
    };

    // A scenario outlives one HTTP request through the preview proxy, so it runs
    // in the background: `/start/<name>` begins it and `/result/<name>` reports it.
    const jobs = yield* Ref.make(
      new Map<
        string,
        { readonly done: boolean; readonly value?: unknown; readonly error?: string }
      >(),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, action, name] = new URL(request.url, "http://host").pathname.split("/");
        const scenario = name === undefined ? undefined : scenarios[name];
        if (action === "start" && scenario !== undefined) {
          // A start while the scenario still runs (a retried test) is refused, and
          // the caller polls the running one instead of racing a second.
          const started = yield* Ref.modify(jobs, (m) => {
            const current = m.get(name!);
            return current !== undefined && !current.done
              ? ([false, m] as const)
              : ([true, new Map(m).set(name!, { done: false })] as const);
          });
          if (!started) return HttpServerResponse.text("running", { status: 409 });
          yield* scenario.pipe(
            Effect.scoped,
            Effect.exit,
            Effect.flatMap((exit) =>
              Ref.update(jobs, (m) =>
                new Map(m).set(
                  name!,
                  Exit.isSuccess(exit)
                    ? { done: true, value: exit.value }
                    : { done: true, error: Cause.pretty(exit.cause) },
                ),
              ),
            ),
            Effect.forkDetach,
          );
          return HttpServerResponse.text("started", { status: 202 });
        }
        if (action === "result" && scenario !== undefined) {
          return yield* HttpServerResponse.json(
            (yield* Ref.get(jobs)).get(name!) ?? { done: false },
          );
        }
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Daytona.CreateSandboxHttp,
        Daytona.CreateSecretHttp,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
