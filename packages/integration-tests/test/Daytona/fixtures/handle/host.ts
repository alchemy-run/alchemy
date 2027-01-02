import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import { reveal } from "alchemy/Util/Redaction";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { fxName, NodeImage } from "../bindings/resources.ts";
import { HandleTarget, PREVIEW_PORT } from "./resources.ts";

/** GET `url` with `headers`, as status and body text. */
const fetchText = (url: string, headers: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers)),
    );
    return { status: response.status, body: yield* response.text };
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** GET `url` until `until` holds (a fresh preview link can take a few seconds to resolve). */
const fetchUntil = (
  url: string,
  until: (r: { readonly status: number; readonly body: string }) => boolean,
  headers: Record<string, string> = {},
) =>
  fetchText(url, headers).pipe(
    Effect.catch((e) => Effect.succeed({ status: 0, body: String(e) })),
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until, times: 20 }),
  );

const served = (r: { readonly body: string }) => r.body.startsWith("fx-preview ");

/** A refusal: a 4xx answer, not a network error (status 0) or a server error. */
const refused = (r: { readonly status: number }) => r.status >= 400 && r.status < 500;

/** An ISO timestamp `ms` from now. */
const fromNow = (ms: number) =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => new Date(now + ms).toISOString()));

/**
 * A deployed host exercising the Daytona sandbox handle: previews, the
 * sandbox lifecycle operations, and the toolbox info modules. Operations that
 * are safe on a stack-owned sandbox run on `HandleTarget` through
 * `ConnectSandbox`; ones that change its lifecycle state or policies run on a
 * sandbox created for the scenario and deleted when it ends, pass or fail.
 */
export default class HandleHost extends Daytona.Sandbox<HandleHost>()(
  "HandleHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const target = yield* Daytona.ConnectSandbox(HandleTarget);
    const boxes = yield* Daytona.CreateSandbox(undefined, { prefix: "alchemy-fx-" });

    /** A runtime sandbox deleted when the scenario's scope closes. */
    const scopedBox = (what: string) =>
      Effect.acquireRelease(
        boxes.create({
          name: fxName(stage, what),
          persistent: true,
          // A safety net: the platform deletes it even if the finalizer never runs.
          lifecyclePolicy: { timeout: "15 minutes", onTimeout: "delete" },
        }),
        (box) => boxes.delete(box.sandboxId).pipe(Effect.ignore),
      );

    const waitStatus = (box: Daytona.ScopedDaytonaSandbox, status: string) =>
      box.getSandbox({ wait_exact: status, timeout_ms: 30_000 }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (s) => s.status === status,
          times: 20,
        }),
        Effect.filterOrFail(
          (s) => s.status === status,
          (s) => new Error(`sandbox is ${s.status}, expected ${status}`),
        ),
      );

    const scenarios: Record<
      string,
      Effect.Effect<object, unknown, Scope.Scope | RuntimeContext>
    > = {
      // Preview URLs, access tokens and signed preview links for a port a server listens on.
      previews: Effect.gen(function* () {
        const script = `require("http").createServer((q, r) => r.end("fx-preview " + q.url)).listen(${PREVIEW_PORT})`;
        yield* Effect.acquireRelease(target.start(["node", "-e", script]), (p) =>
          p.kill().pipe(Effect.ignore),
        );
        yield* Effect.addFinalizer(() =>
          target.previews.deleteSandboxPort({ port: PREVIEW_PORT }).pipe(Effect.ignore),
        );
        yield* target.waitUntilReady({ port: PREVIEW_PORT }, { timeout: "1 minute" });

        // The cross-provider port handle forwards path and query with its token.
        const port = yield* target.getTcpPort(PREVIEW_PORT);
        const viaPort = yield* port.fetch(HttpClientRequest.get("/hello?x=1")).pipe(
          Effect.flatMap((r) => r.text),
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (body) => body.startsWith("fx-preview "),
            times: 20,
          }),
        );

        // The raw preview URL takes the token in `x-daytona-preview-token`; without it, it's private.
        const preview = yield* target.previews.createSandboxPreviewUrl({ port: PREVIEW_PORT });
        const withToken = yield* fetchUntil(`${preview.url.replace(/\/$/, "")}/raw`, served, {
          "x-daytona-preview-token": reveal(preview.token),
        });
        const anonymous = yield* fetchText(preview.url);
        const exposed = yield* target.previews.getSandboxPort({ port: PREVIEW_PORT });
        const listed = yield* target.previews.listSandboxPorts({});

        // A ports-only sandbox access token opens the preview as a bearer token.
        const access = yield* target.mintSandboxAccessToken({
          body: { operations: [], ports: [PREVIEW_PORT], ttl_seconds: 300 },
        });
        const withAccessToken = yield* fetchUntil(
          `${preview.url.replace(/\/$/, "")}/bearer`,
          served,
          {
            authorization: `Bearer ${reveal(access.access_token)}`,
          },
        );

        // A signed link needs no header, and stops resolving once links are revoked.
        const signed = yield* target.previews.createSandboxSignedPreviewUrl({
          port: PREVIEW_PORT,
          body: { expires_in_seconds: 120 },
        });
        const signedUrl = reveal(signed.url);
        const viaSigned = yield* fetchUntil(signedUrl, served);
        const now = yield* Clock.currentTimeMillis;
        yield* target.previews.revokeSandboxSignedPreviewUrls();
        const afterRevoke = yield* fetchUntil(signedUrl, refused);

        // A public port serves without any credential.
        const opened = yield* target.previews.setSandboxPort({ port: PREVIEW_PORT, public: true });
        const viaPublic = yield* fetchUntil(preview.url, served);

        yield* target.previews.deleteSandboxPort({ port: PREVIEW_PORT });
        const afterDelete = yield* target.previews.listSandboxPorts({});

        return {
          viaPort,
          withToken: withToken.body,
          anonymousServed: served(anonymous),
          exposedPublic: exposed.public,
          exposedUrl: exposed.url === preview.url,
          listed: listed.ports.some((p) => p.port === PREVIEW_PORT),
          accessOperations: access.operations,
          accessPorts: access.ports,
          accessTokenType: access.token_type,
          withAccessToken: withAccessToken.body,
          viaSigned: viaSigned.body,
          signedExpiresInFuture: Date.parse(signed.expires_at) > now,
          signedHostHidesSandboxId: !new URL(signedUrl).hostname.includes(yield* target.sandboxId),
          afterRevokeStatus: afterRevoke.status,
          afterRevokeServed: served(afterRevoke),
          openedPublic: opened.public,
          viaPublic: viaPublic.body,
          listedAfterDelete: afterDelete.ports.some((p) => p.port === PREVIEW_PORT),
        };
      }),

      // Read-only and token operations on the stack-owned sandbox.
      handle: Effect.gen(function* () {
        const sandboxId = yield* target.sandboxId;
        const path = "/tmp/fx-handle-signed.txt";
        const content = `signed ${stage}`;
        yield* target.files.write(path, content);
        const file = yield* target.signSandboxFileUrl({
          method: "GET",
          path,
          expires_at: yield* fromNow(5 * 60_000),
        });
        const download = yield* fetchText(reveal(file.url));

        const access = yield* target.mintSandboxAccessToken({
          body: { operations: ["toolbox:exec"], ttl_seconds: 600 },
        });
        const logs = yield* target.getSandboxLogs();
        const consoleLogs = yield* target.getSandboxConsoleLogs();
        const idle = yield* target.resetSandboxIdleTimer();
        const policy = yield* target.getSandboxNetworkPolicy();

        return {
          signedMethod: file.method,
          signedPath: file.path,
          download,
          accessOperations: access.operations,
          accessPorts: access.ports ?? null,
          accessTokenType: access.token_type,
          logsType: typeof logs,
          consoleLogsType: typeof consoleLogs,
          idleId: idle.id === sandboxId,
          idleSource: idle.lifecycle_policy.last_activity_source,
          idleActivityAt: typeof idle.lifecycle_policy.last_activity_at,
          policyETag: typeof policy.eTag,
          policyRevision: typeof policy.desired_revision,
        };
      }),

      // The toolbox info modules on the stack-owned sandbox.
      info: Effect.gen(function* () {
        const info = yield* target.info.getInfo();
        const version = yield* target.info.getVersion();
        const metrics = yield* target.system.getSystemMetrics();
        const value = `env-${stage}`;
        yield* target.env.setEnv({ env: { FX_HANDLE_ENV: value } });
        const set = yield* target.exec("printenv FX_HANDLE_ENV");
        yield* target.env.setEnv({ unset: ["FX_HANDLE_ENV"] });
        const unset = yield* target.exec("printenv FX_HANDLE_ENV");
        const docker = yield* target.docker.getDockerStatus({});
        return {
          version: info.version,
          workDir: info.workDir,
          toolboxVersion: version.version,
          cpuCount: metrics.cpuCount,
          cpuUtilization: metrics.cpuUtilization,
          memoryTotalBytes: metrics.memoryTotalBytes,
          memoryUsageBytes: metrics.memoryUsageBytes,
          diskTotalBytes: metrics.diskTotalBytes,
          timestamp: metrics.timestamp,
          envSet: set.stdout.trim(),
          envUnset: { exitCode: unset.exitCode, stdout: unset.stdout.trim() },
          dockerState: docker.state,
          dockerOwner: docker.owner,
        };
      }),

      // Labels, network policy, lifecycle policy and signing-key rotation on a runtime sandbox.
      // Stop the sandbox when one process in it exits.
      exitAction: Effect.gen(function* () {
        const box = yield* scopedBox("handle-exit");
        const proc = yield* box.start(["sleep", "5"]);
        const { pid } = yield* box.processes.getProcess({ id: proc.processId });
        const armed = yield* box.createSandboxProcessExitAction({ action: "stop", pid: pid ?? 0 });
        const read = yield* box.getSandboxProcessExitAction();
        // The action is read through the sandbox, which no longer answers once
        // it has stopped: the stop itself shows the action fired.
        const stopped = yield* waitStatus(box, "stopped");
        return {
          armed: armed.status,
          action: read.action,
          pidMatches: read.pid === pid,
          status: stopped.status,
        };
      }),
      policies: Effect.gen(function* () {
        const box = yield* scopedBox("handle-policies");

        const before = (yield* box.getSandbox()).labels ?? {};
        const setLabels = yield* box.setSandboxLabels({
          labels: { ...before, fx: "after", extra: "1" },
        });
        const labels = (yield* box.getSandbox()).labels ?? {};

        const p0 = yield* box.getSandboxNetworkPolicy();
        const p1 = yield* box.setSandboxNetworkPolicy({
          ifMatch: p0.eTag ?? "",
          body: { allow_domains: ["example.com"] },
        });
        // Wait for p1 to apply, so the probe below meets a settled policy rather
        // than a transition in progress.
        yield* box.getSandboxNetworkPolicy().pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (p) => p.applied_revision === p1.desired_revision || p.status === "failed",
            times: 30,
          }),
        );
        // Reusing the first revision's ETag is refused as stale.
        const stale = yield* box
          .setSandboxNetworkPolicy({ ifMatch: p0.eTag ?? "", body: null })
          .pipe(
            Effect.as("accepted"),
            Effect.catchTag(
              ["StaleNetworkPolicyRevision", "NetworkPolicyTransitionInProgress"],
              (e) => Effect.succeed(e._tag),
            ),
          );
        const p2 = yield* box.getSandboxNetworkPolicy();

        const updated = yield* box.updateSandboxLifecyclePolicy({
          idle_expiry_seconds: 900,
          on_idle_timeout: "stop",
          timeout_seconds: 1200,
          on_timeout: "delete",
        });
        const lifecycle = (yield* box.getSandbox()).lifecycle_policy;

        // Rotating the signing key revokes the file links signed with the old one.
        const path = "/tmp/fx-rotate.txt";
        yield* box.files.write(path, "rotate");
        const file = yield* box.signSandboxFileUrl({
          method: "GET",
          path,
          expires_at: yield* fromNow(5 * 60_000),
        });
        const url = reveal(file.url);
        const beforeRotate = yield* fetchText(url);
        yield* box.rotateSandboxSigningKey();
        const afterRotate = yield* fetchUntil(url, refused);

        return {
          setLabels: setLabels.labels,
          labels,
          ownerLabelsKept: Object.keys(before)
            .filter((k) => k.startsWith("alchemy."))
            .every((k) => labels[k] === before[k]),
          p0ETag: typeof p0.eTag,
          p1Domains: p1.desired?.allow_domains ?? null,
          stale,
          p2Domains: p2.desired?.allow_domains ?? null,
          p2BlockAll: p2.desired?.block_all ?? null,
          revisionAdvanced: p2.desired_revision > p0.desired_revision,
          updated: {
            idle: updated.lifecycle_policy.idle_expiry_seconds,
            onIdle: updated.lifecycle_policy.on_idle_timeout,
            timeout: updated.lifecycle_policy.timeout_seconds,
            onTimeout: updated.lifecycle_policy.on_timeout,
          },
          observed: {
            idle: lifecycle?.idle_expiry_seconds,
            onIdle: lifecycle?.on_idle_timeout,
            timeout: lifecycle?.timeout_seconds,
            onTimeout: lifecycle?.on_timeout,
          },
          beforeRotate: beforeRotate.body,
          afterRotateStatus: afterRotate.status,
          afterRotateServed: afterRotate.body === "rotate",
        };
      }),

      // The binding's own event socket: subscribe, unsubscribe and ping on a live connection.
      events: Effect.gen(function* () {
        const box = yield* scopedBox("handle-events");
        const conn = yield* boxes.connectEvents({ initialSubscriptions: [{ id: box.sandboxId }] });
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        const reader = yield* conn.events.pipe(
          Stream.runForEach((frame) => Ref.update(seen, (all) => [...all, frame.type])),
          Effect.forkScoped,
        );
        const count = (type: string, atLeast: number) =>
          Ref.get(seen).pipe(
            Effect.map((all) => all.filter((t) => t === type).length),
            Effect.repeat({
              schedule: Schedule.spaced("250 millis"),
              until: (n) => n >= atLeast,
              times: 40,
            }),
          );
        const snapshots = yield* count("snapshot", 1);
        yield* conn.ping;
        const pongs = yield* count("pong", 1);
        yield* conn.unsubscribe([box.sandboxId]);
        yield* conn.subscribe([box.sandboxId]);
        const resubscribed = (yield* count("snapshot", snapshots + 1)) > snapshots;
        const outsider = (yield* target.getSandbox()).id;
        const outside = yield* conn.subscribe([outsider]).pipe(
          Effect.as("subscribed"),
          Effect.catchTag("Daytona.NameOutsidePrefix", (e) => Effect.succeed(e._tag)),
        );
        yield* conn.close;
        const ended = yield* Fiber.await(reader).pipe(
          Effect.map(Exit.isSuccess),
          Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.succeed(false) }),
        );
        return { snapshots, pongs, resubscribed, outside, ended };
      }),

      // Stop/start, pause/resume and restart, observed through the sandbox's event socket.
      power: Effect.gen(function* () {
        const box = yield* scopedBox("handle-power");
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        const conn = yield* box.watchEvents();
        yield* conn.events.pipe(
          Stream.runForEach((frame) =>
            frame.type === "snapshot" || frame.type === "event"
              ? Ref.update(seen, (all) => [...all, frame.status])
              : Effect.void,
          ),
          Effect.forkScoped,
        );

        yield* box.exec("echo kept > /var/tmp/fx-marker");
        yield* box.stopSandbox();
        yield* waitStatus(box, "stopped");
        yield* box.startSandbox();
        yield* waitStatus(box, "running");
        const marker = (yield* box.exec("cat /var/tmp/fx-marker")).stdout.trim();

        // `getSandbox` can answer `running` a moment before pause stops refusing a booting sandbox.
        yield* box.pauseSandbox().pipe(
          Effect.retry({
            while: (e) => e._tag === "Conflict",
            schedule: Schedule.spaced("1 second"),
            times: 20,
          }),
        );
        yield* waitStatus(box, "paused");
        yield* box.resumeSandbox();
        yield* waitStatus(box, "running");
        const resumed = (yield* box.exec("echo resumed")).stdout.trim();

        const startedBefore = (yield* box.getSandbox()).started_at;
        yield* box.restartSandbox();
        const restarted = yield* box.getSandbox().pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (s) => s.status === "running" && s.started_at !== startedBefore,
            times: 30,
          }),
        );
        const afterRestart = (yield* box.exec("echo restarted")).stdout.trim();

        // Events can lag the API's status; give the socket a moment to catch up.
        const statuses = yield* Ref.get(seen).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (all) =>
              all.includes("stopped") && all.includes("paused") && all.at(-1) === "running",
            times: 20,
          }),
        );
        return {
          marker,
          resumed,
          restartedAt: restarted.started_at !== startedBefore,
          afterRestart,
          statuses,
        };
      }),

      // A fork copies the source's disk and is deleted with the scenario.
      fork: Effect.gen(function* () {
        const box = yield* scopedBox("handle-fork-src");
        yield* box.exec("echo forked > /var/tmp/fx-marker");
        const op = yield* box.forkSandbox({ body: { name: fxName(stage, "handle-fork") } });
        // Register the fork's cleanup first, then a safety net the platform
        // enforces even if the finalizer never runs.
        yield* Effect.addFinalizer(() => boxes.delete(op.id).pipe(Effect.ignore));
        const pending = yield* boxes.get(op.id);
        if (pending !== undefined) {
          yield* pending.updateSandboxLifecyclePolicy({
            timeout_seconds: 900,
            on_timeout: "delete",
          });
        }
        const fork = yield* boxes.waitUntilRunning(op.id);
        const marker = (yield* fork.exec("cat /var/tmp/fx-marker")).stdout.trim();
        const forkInfo = yield* fork.getSandbox();
        return {
          forkedFrom: op.forked_from === box.sandboxId,
          observedForkedFrom: forkInfo.forked_from === box.sandboxId,
          name: fork.name,
          status: op.status,
          marker,
          safetyNet: forkInfo.lifecycle_policy?.on_timeout ?? null,
        };
      }),
    };

    // A scenario can outlive one HTTP request through the preview proxy, so it
    // runs in the background: `/start/<name>` begins it and `/result/<name>` reports it.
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
        Daytona.ConnectSandboxHttp,
        Daytona.CreateSandboxHttp,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
