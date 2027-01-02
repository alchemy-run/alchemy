import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import { fxName, fxSecretName, NodeImage, Target } from "./resources.ts";

interface Job {
  readonly done: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

/**
 * A deployed host exercising the runtime bindings over their HTTP
 * implementations, one route per behavior. Each binding mints its own
 * least-privilege key at deploy.
 */
export default class BindingsHost extends Daytona.Sandbox<BindingsHost>()(
  "BindingsHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const secrets = yield* Daytona.CreateSecret({ prefix: "ALCHEMY_FX_" });
    const boxes = yield* Daytona.CreateSandbox(undefined, { prefix: "alchemy-fx-" });
    const target = yield* Daytona.ConnectSandbox(Target);
    const images = yield* Daytona.CreateImage({ prefix: "alchemy-fx-" });
    const snapshots = yield* Daytona.CreateSnapshot({ prefix: "alchemy-fx-" });
    const usage = yield* Daytona.ReadUsage();
    const org = yield* Daytona.ReadOrganization();
    const audit = yield* Daytona.ReadAuditLogs();
    const v0 = yield* Daytona.MigrateV0();
    // A one-step Dockerfile, so the image has a build to list. The image is
    // deleted when the scenario ends, pass or fail.
    const imageScenario = Effect.gen(function* () {
      const name = fxName(stage, "image");
      const image = yield* images.create({
        name,
        dockerfile: "FROM alpine:3.20\nRUN echo built > /built.txt\n",
      });
      const observed = yield* Effect.gen(function* () {
        const builds = yield* images.builds(image.imageId);
        // `list` reads the search index, which can lag a fresh image.
        const listed = yield* images.list({ name }).pipe(
          Effect.map((all) => all.some((img) => img.imageId === image.imageId)),
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (found) => found,
            times: 15,
          }),
        );
        return { builds: builds.map((b) => b.status), listed };
      }).pipe(Effect.ensuring(images.delete(image.imageId).pipe(Effect.ignore)));
      const after = yield* images.get(image.imageId);
      return { name: image.name, ...observed, gone: after === undefined };
    });
    const imageJob = yield* Ref.make<Job | undefined>(undefined);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://host");
        if (url.pathname === "/secret") {
          const name = fxSecretName(stage);
          yield* secrets.set({ name, value: Redacted.make("v1"), allowedDomains: ["example.com"] });
          const stored = yield* secrets.get(name);
          // `list` is backed by search, which lags a change by a few seconds.
          const listed = yield* secrets.list().pipe(
            Effect.map((all) => all.some((s) => s.name === name)),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (found) => found,
              times: 15,
            }),
            Effect.ensuring(secrets.delete(name).pipe(Effect.ignore)),
          );
          const after = yield* secrets.get(name);
          return yield* HttpServerResponse.json({
            stored: stored?.name,
            domains: stored?.allowedDomains,
            listed,
            gone: after === undefined,
          });
        }
        if (url.pathname === "/sandbox") {
          const box = yield* boxes.create({ name: fxName(stage, "probe") });
          const result = yield* box.exec("echo created");
          yield* boxes.delete(box.sandboxId);
          return yield* HttpServerResponse.json({ name: box.name, stdout: result.stdout.trim() });
        }
        if (url.pathname === "/connect") {
          const result = yield* target.exec("echo connected");
          return yield* HttpServerResponse.json({ stdout: result.stdout.trim() });
        }
        // The image build can outlast one request through the preview proxy, so it
        // runs in the background: `/start/image` begins it, `/result/image` reports it.
        if (url.pathname === "/start/image") {
          // A second start while the build runs (a retried test) polls the running one.
          const started = yield* Ref.modify(imageJob, (job): readonly [boolean, Job | undefined] =>
            job !== undefined && !job.done ? [false, job] : [true, { done: false }],
          );
          if (!started) return HttpServerResponse.text("running", { status: 409 });
          yield* imageScenario.pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Ref.set(
                imageJob,
                Exit.isSuccess(exit)
                  ? { done: true, value: exit.value }
                  : { done: true, error: Cause.pretty(exit.cause) },
              ),
            ),
            Effect.forkDetach,
          );
          return HttpServerResponse.text("started", { status: 202 });
        }
        if (url.pathname === "/result/image") {
          return yield* HttpServerResponse.json((yield* Ref.get(imageJob)) ?? { done: false });
        }
        if (url.pathname === "/snapshot") {
          const sandboxId = yield* target.sandboxId;
          const snap = yield* snapshots.capture({ sandboxId, name: fxName(stage, "snap") });
          yield* snapshots.delete(snap.snapshotId);
          return yield* HttpServerResponse.json({
            name: snap.name,
            source: snap.sourceSandboxId === sandboxId,
          });
        }
        if (url.pathname === "/usage") {
          const orgId = yield* usage.orgId;
          const limits =
            orgId === undefined ? undefined : yield* usage.getOrgLimits({ org_id: orgId });
          return yield* HttpServerResponse.json({
            projectId: yield* usage.projectId,
            hasLimits: limits !== undefined,
          });
        }
        if (url.pathname === "/org") {
          const roles = yield* org.listRoles({});
          return yield* HttpServerResponse.json({ roles: roles.roles.map((r) => r.id) });
        }
        if (url.pathname === "/v0") {
          const summary = yield* v0.getV0MigrationSummary();
          return yield* HttpServerResponse.json({ sandboxesImported: summary.sandboxes_imported });
        }
        if (url.pathname === "/audit") {
          const actions = yield* audit.listAuditActions({});
          return yield* HttpServerResponse.json({
            targets: actions.targets.map((t) => t.target_type),
          });
        }
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Daytona.CreateSecretHttp,
        Daytona.CreateSandboxHttp,
        Daytona.ConnectSandboxHttp,
        Daytona.CreateImageHttp,
        Daytona.CreateSnapshotHttp,
        Daytona.ReadUsageHttp,
        Daytona.ReadOrganizationHttp,
        Daytona.ReadAuditLogsHttp,
        Daytona.MigrateV0Http,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
