// The dashboard on Cloudflare: the layers and props that an app's own `Cloudflare.Worker` class
// gives `alchemyDashboard()`. This module runs at deploy and in the Worker, so it imports no Node
// module.
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  AuthTokenSecretName,
  DEFAULT_STATE_STORE_NAME,
  stateStoreSecretName,
} from "@alchemy.run/cloudflare/StateStore/Token";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { accessTokenGate } from "./internal/AccessJwt.ts";
import { stateStoreClient } from "./internal/StateStore.ts";
import { Personal, PersonalParts, StackBoxChanges } from "./internal/UiStateSchema.ts";
import { AlchemyState, Gate, UiState, UiStateError } from "./Services.ts";

/**
 * `AlchemyState` from the account's Alchemy state store: a service binding to the store's Worker, and
 * the store's token from the Secrets Store. Both are looked up, never managed: destroying the stack
 * leaves them in place.
 */
export const CloudflareStateStore = (
  options: {
    /** The Worker name of the state store. @default "alchemy-state-store" */
    readonly worker?: string | undefined;
    /** The Secrets Store that holds the store's token. @default { name: "default_secrets_store" } */
    readonly secretsStore?: { readonly storeId: string } | { readonly name: string } | undefined;
  } = {},
) =>
  Layer.effect(
    AlchemyState,
    Effect.gen(function* () {
      const worker = options.worker ?? DEFAULT_STATE_STORE_NAME;
      const store = Cloudflare.SecretsStore.Store.lookup(
        options.secretsStore ?? { name: "default_secrets_store" },
      );
      const fetch = yield* Cloudflare.Workers.Fetch(Cloudflare.Worker.lookup({ name: worker }));
      const token = yield* Cloudflare.SecretsStore.ReadSecret(
        Cloudflare.SecretsStore.Secret.lookup({
          storeId: store.storeId,
          name: stateStoreSecretName(AuthTokenSecretName, worker),
        }),
      );
      // The bindings read the Worker's env, which a request has; RuntimeContext only marks that.
      return stateStoreClient({
        fetch: (request) => fetch(request).pipe(Effect.provide(RuntimeContext.phantom)),
        // A Secrets Store read fails now and then. The retry is that of the store's own Worker,
        // `retrySecretRead` in `StateStore/Store.ts`, a module that this Worker cannot import.
        token: token.get().pipe(
          Effect.retry({
            schedule: Schedule.max([Schedule.exponential("100 millis"), Schedule.recurs(3)]),
          }),
          Effect.provide(RuntimeContext.phantom),
        ),
      });
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(Cloudflare.Workers.FetchBinding, Cloudflare.SecretsStore.ReadSecretBinding),
    ),
  );

/**
 * A `Gate` that lets in only a request with a valid Cloudflare Access token of the Worker's own Access
 * application, the one of its `access` prop. In the seconds after a first deploy, before the
 * application is in front of the Worker, `/api/*` answers 403 and no data; the static page itself
 * answers 200.
 *
 * The Worker checks the token itself: Cloudflare does not give `ctx.access` to a Worker with static
 * assets. Alchemy declares the application of the `access` prop as `Access` in the Worker's own
 * namespace, so its full name is the Worker's with `/Access`; its audience is bound to the Worker as
 * `CLOUDFLARE_ACCESS_AUD`. Its sign-out is the Access logout on the Worker's own host.
 */
export const AccessGate = Layer.effect(
  Gate,
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker;
    const application = yield* Cloudflare.Access.Application.ref(`${worker.FQN}/Access`);
    return accessTokenGate(yield* Output.named(application.aud, "CLOUDFLARE_ACCESS_AUD"));
  }),
);

/**
 * The address of the UI state: with the Worker's script name, the class name and the instance name
 * are where the data lives. Renaming one of them starts from an empty state.
 */
const UI_STATE_CLASS = "DashboardUiState";
const UI_STATE_INSTANCE = "ui-state";

const BOXES_PREFIX = "boxes:";

const readStackBoxChanges = Schema.decodeUnknownOption(StackBoxChanges);
const readPersonal = Schema.decodeUnknownOption(Personal);

/** The parts of `person` that are stored and still read with their schema. */
const storedParts = (get: (key: string) => unknown, person: string) =>
  Object.entries(PersonalParts).flatMap(([name, schema]) => {
    const value = get(`${name}:${person}`);
    return Option.isSome(Schema.decodeUnknownOption(schema)(value)) ? [[name, value] as const] : [];
  });

/**
 * The one object that keeps the UI state, in the synchronous key-value storage of its SQLite store:
 * `boxes:<stack>` holds the box changes of a stack, and `<part>:<person>` a part of a person's state,
 * such as `stackList:<person>`.
 */
export class DashboardUiStateObject extends Cloudflare.DurableObject<DashboardUiStateObject>()(
  UI_STATE_CLASS,
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.sync(() => {
      const kv = state.raw.storage.kv;
      return {
        read: (person: string) =>
          Effect.sync(() => {
            // From entries, so a stack named `__proto__` is an own key.
            const boxes = Object.fromEntries(
              [...kv.list({ prefix: BOXES_PREFIX })].flatMap(([key, value]) => {
                const changes = readStackBoxChanges(value);
                return Option.isSome(changes)
                  ? [[key.slice(BOXES_PREFIX.length), changes.value] as const]
                  : [];
              }),
            );
            const personal = Option.getOrElse(
              readPersonal(Object.fromEntries(storedParts((key) => kv.get(key), person))),
              () => ({}),
            );
            return { boxes, personal };
          }),
        setBoxes: (stack: string, changes: StackBoxChanges) =>
          Effect.sync(() => {
            const key = `${BOXES_PREFIX}${stack}`;
            if (Object.keys(changes).length === 0) {
              kv.delete(key);
            } else {
              kv.put(key, changes);
            }
          }),
        setPersonal: (person: string, parts: Personal) =>
          Effect.sync(() => {
            for (const [name, value] of Object.entries(parts)) {
              kv.put(`${name}:${person}`, value);
            }
          }),
      };
    });
  }),
) {}

/**
 * `UiState` in `DashboardUiStateObject`, by RPC to its one instance. Any failure is `UiStateError`
 * with no text: an RPC error can carry a message of the object. The layer yields the object's class,
 * so a Worker that is given it binds and hosts the object.
 */
export const DurableObjectUiState = Layer.effect(
  UiState,
  Effect.gen(function* () {
    const objects = yield* DashboardUiStateObject;
    // A stub per call: a stub made in one request refuses I/O in the next one.
    const call = <A>(
      use: (object: ReturnType<typeof objects.getByName>) => Effect.Effect<A, unknown>,
    ) =>
      Effect.suspend(() => use(objects.getByName(UI_STATE_INSTANCE))).pipe(
        Effect.catchCause(() => Effect.fail(new UiStateError())),
      );
    return UiState.of({
      read: (person) => call((object) => object.read(person)),
      setBoxes: (stack, changes) => call((object) => object.setBoxes(stack, changes)),
      setPersonal: (person, parts) => call((object) => object.setPersonal(person, parts)),
    });
  }),
);

/** The props of the dashboard's Worker, for the app's own Worker class to spread. */
export const dashboardWorkerProps = {
  compatibility: { date: "2026-10-28" },
  assets: {
    // The built page. This module is `src/Cloudflare.ts` or `lib/Cloudflare.js`: both one folder
    // below the package's root.
    directory: `${import.meta.dirname}/../lib/ui`,
    notFoundHandling: "single-page-application" as const,
    runWorkerFirst: ["/api/*"],
  },
  // No invocation logs: a request URL names stacks and stages. The Worker logs only the operation
  // and status of a failed store request.
  observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
  // The UI state's object runs the new code right after a deploy, as the Worker does.
  codeUpdateStrategy: { mode: "immediate" as const },
};
