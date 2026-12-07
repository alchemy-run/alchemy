import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import * as Gateway from "alchemy/Gateway";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { fxName, fxSecretName, NodeImage, Target } from "./resources.ts";

/**
 * A deployed host exercising the runtime bindings over their HTTP
 * implementations, one route per behavior. Each binding mints its own
 * least-privilege key at deploy.
 */
export default class BindingsHost extends DaytonaV2.Sandbox<BindingsHost>()(
  "BindingsHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const secrets = yield* DaytonaV2.CreateSecret({ prefix: "ALCHEMY_FX_" });
    const boxes = yield* DaytonaV2.CreateSandbox(undefined, { prefix: "alchemy-fx-" });
    const target = yield* DaytonaV2.ConnectSandbox(Target);
    const images = yield* DaytonaV2.CreateImage({ prefix: "alchemy-fx-" });
    const snapshots = yield* DaytonaV2.CreateSnapshot({ prefix: "alchemy-fx-" });
    const usage = yield* DaytonaV2.ReadUsage();
    const org = yield* DaytonaV2.ReadOrganization();
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://host");
        if (url.pathname === "/secret") {
          const name = fxSecretName(stage);
          yield* secrets.set({ name, value: Redacted.make("v1"), allowedDomains: ["example.com"] });
          const stored = yield* secrets.get(name);
          yield* secrets.delete(name);
          const after = yield* secrets.get(name);
          return yield* HttpServerResponse.json({
            stored: stored?.name,
            domains: stored?.allowedDomains,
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
        if (url.pathname === "/image") {
          const image = yield* images.create({
            name: fxName(stage, "image"),
            image: "alpine:3.20",
          });
          yield* images.delete(image.imageId);
          const after = yield* images.get(image.imageId);
          return yield* HttpServerResponse.json({ name: image.name, gone: after === undefined });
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
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        DaytonaV2.CreateSecretHttp,
        DaytonaV2.CreateSandboxHttp,
        DaytonaV2.ConnectSandboxHttp,
        DaytonaV2.CreateImageHttp,
        DaytonaV2.CreateSnapshotHttp,
        DaytonaV2.ReadUsageHttp,
        DaytonaV2.ReadOrganizationHttp,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
