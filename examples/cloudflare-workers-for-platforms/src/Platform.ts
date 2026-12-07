import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Dispatch, Templates, TenantTemplate, Tenants } from "./Tenants.ts";

/** A typed failure, answered with its tag and message. */
const failure = (status: number) => (error: { _tag: string; message?: string }) =>
  HttpServerResponse.json({ error: error._tag, message: error.message }, { status });

/** A dispatch to a tenant's Worker that rejected, with Cloudflare's message. */
class DispatchFailed extends Data.TaggedError("DispatchFailed")<{ message: string }> {}

/** A tenant id outside the platform's naming convention. */
class InvalidTenant extends Data.TaggedError("InvalidTenant")<{ message: string }> {}

/**
 * The template's code isn't the code this platform Worker was deployed with:
 * a deploy is in progress. This request stays on this version, so retry in a
 * new one.
 */
class TemplateChanged extends Data.TaggedError("TemplateChanged")<{ message: string }> {}

/** Per-invocation limits on every dispatched tenant Worker. */
const LIMITS = { cpuMs: 50, subRequests: 10 };

/** A tenant id: lowercase letters, digits and dashes, up to 32. */
const TENANT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * The platform Worker. It creates and deletes tenants' Workers at runtime from
 * the template, and routes `/t/:tenant/*` to each tenant's own Worker.
 *
 * - `POST /tenants/:id`: put the tenant's Worker, from the template's code.
 * - `GET /tenants`: list the tenants.
 * - `DELETE /tenants/:id`: delete the tenant's Worker, with its Durable Objects' data.
 * - `/t/:id/*`: the tenant's Worker, with its egress through the outbound Worker.
 */
export default class Platform extends Cloudflare.Worker<Platform>()(
  "Platform",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const scripts = yield* Cloudflare.WorkersForPlatforms.WriteScripts();
    const dispatch = yield* Dispatch;
    const stage = yield* Alchemy.Stage;
    const tenants = yield* (yield* Tenants).name;
    const templates = yield* (yield* Templates).name;
    const template = yield* TenantTemplate;
    const templateName = yield* template.workerName;
    const templateEtag = yield* template.etag;
    const templateMetadata = yield* template.uploadMetadata;

    // Cloudflare names a Durable Object namespace after its Worker and class
    // across the whole account, so the stage goes into each tenant's Worker
    // name: staging's `acme` and production's `acme` are two Workers.
    const scriptName = (tenant: string) => `${stage}-${tenant}`;

    const tenantId = (id: string) =>
      TENANT_ID.test(id)
        ? Effect.succeed(id)
        : Effect.fail(
            new InvalidTenant({
              message: `A tenant id is lowercase letters, digits and dashes, up to 32: got ${JSON.stringify(id)}.`,
            }),
          );

    // A tenant's Worker is the template's deployed code, uploaded with the
    // metadata the template's deploy recorded: its bindings, Durable Objects,
    // compatibility settings, limits, observability and code update strategy.
    const putTenant = (id: string) =>
      Effect.gen(function* () {
        const tenant = yield* tenantId(id);
        const script = scriptName(tenant);
        const name = yield* templateName;
        const content = yield* scripts.getScriptContent(yield* templates, name);
        const metadata = yield* templateMetadata;
        if (
          content === undefined ||
          metadata === undefined ||
          content.etag !== (yield* templateEtag)
        ) {
          return yield* new TemplateChanged({
            message: `Template "${name}" isn't the code this platform Worker was deployed with: retry in a new request.`,
          });
        }
        const put = yield* scripts.putScript(yield* tenants, script, {
          metadata: {
            ...metadata,
            bindings: metadata.bindings?.map((binding) => {
              // The template's own Durable Objects: the tenant gets its own.
              if (binding.type === "durable_object_namespace" && binding.scriptName === name) {
                const { scriptName: _template, ...own } = binding;
                return own;
              }
              // The Worker's name, as Alchemy binds it: the tenant's Worker is its own.
              if (binding.type === "plain_text" && binding.name === "ALCHEMY_WORKER_NAME") {
                return { ...binding, text: script };
              }
              return binding;
            }),
          },
          modules: content.modules,
          mainModule: content.mainModule,
        });
        return { tenant, script, etag: put.etag };
      });

    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const url = new URL(request.url, "http://platform");
      const [root, id, ...rest] = url.pathname.split("/").filter(Boolean);

      if (root === "tenants" && !id && request.method === "GET") {
        const prefix = scriptName("");
        const listed = yield* scripts.listScripts(yield* tenants);
        return yield* HttpServerResponse.json(
          listed.flatMap(({ name }) =>
            name.startsWith(prefix) ? [name.slice(prefix.length)] : [],
          ),
        );
      }
      if (root === "tenants" && id && request.method === "POST") {
        return yield* HttpServerResponse.json(yield* putTenant(id));
      }
      if (root === "tenants" && id && request.method === "DELETE") {
        // `force` deletes the tenant's Durable Objects and their data with it.
        yield* scripts.deleteScript(yield* tenants, scriptName(yield* tenantId(id)), {
          force: true,
        });
        return yield* HttpServerResponse.json({ deleted: id });
      }
      if (root === "t" && id) {
        const tenant = yield* tenantId(id);
        const worker = yield* dispatch.get(
          scriptName(tenant),
          {},
          { limits: LIMITS, outbound: { tenant } },
        );
        return yield* Effect.tryPromise({
          try: () => worker.fetch(new Request(`https://tenant/${rest.join("/")}`)),
          catch: (error) =>
            new DispatchFailed({ message: error instanceof Error ? error.message : String(error) }),
        }).pipe(
          Effect.map(HttpServerResponse.fromWeb),
          // A name with no Worker. A just-deleted tenant fails with "this
          // worker has been deleted via a force-delete", "Durable Object
          // Namespace was deleted" or "Network connection lost" for a while
          // instead, so a platform that must answer 404 at once
          // checks its own record of tenants. Any other rejection answers 500
          // with its message.
          Effect.catchTag("DispatchFailed", (error) =>
            Effect.gen(function* () {
              if (!error.message.startsWith("Worker not found")) return yield* error;
              return yield* HttpServerResponse.json({ error: "no such tenant" }, { status: 404 });
            }),
          ),
        );
      }
      return HttpServerResponse.text("platform", { status: 404 });
    });

    return {
      fetch: route.pipe(
        Effect.catchTags({
          InvalidTenant: failure(400),
          TemplateChanged: failure(503),
        }),
        Effect.catch(failure(500)),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.WorkersForPlatforms.WriteScriptsHttp,
        Cloudflare.WorkersForPlatforms.GetBinding,
      ),
    ),
  ),
) {}
