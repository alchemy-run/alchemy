// A stand-in for the HTTP API of Alchemy's Cloudflare state store Worker, over the fixture stacks:
// the same routes, bearer token, path encoding and empty answers.
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import { alchemyDashboard } from "../src/index.ts";
import { stateStoreClient, SUPPORTED_VERSION } from "../src/internal/StateStore.ts";
import type { Personal, StackBoxChanges } from "../src/internal/UiStateSchema.ts";
import { AlchemyState, Gate, UiState } from "../src/Services.ts";
import { FIXTURE_STACKS, type FixtureStage } from "./Fixtures.ts";

export const MOCK_TOKEN = "mock-state-store-token";

type Handler = (request: Request) => Promise<Response>;

/** The client of the store that `handler` serves, with the mock token. A thrown error fails a request. */
export const storeClient = (
  handler: Handler,
  token: Effect.Effect<Redacted.Redacted<string>> = Effect.succeed(Redacted.make(MOCK_TOKEN)),
) =>
  stateStoreClient({
    fetch: (request) =>
      HttpClientRequest.toWeb(request).pipe(
        Effect.flatMap((web) => Effect.tryPromise(() => handler(web))),
        Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      ),
    token,
  });

/** A gate that lets everyone in as `person`, with the sign-out address `signOut`. */
export const openGate = (signOut?: string, person = "dev") =>
  Gate.of({ admits: () => Effect.succeed({ person }), signOut });

/** A `UiState` in memory, which forgets everything when the process ends. */
export const memoryUiState = () => {
  const boxes = new Map<string, StackBoxChanges>();
  const personal = new Map<string, Personal>();
  return UiState.of({
    read: (person) =>
      Effect.sync(() => ({
        boxes: Object.fromEntries(boxes),
        personal: personal.get(person) ?? {},
      })),
    setBoxes: (stack, changes) =>
      Effect.sync(() => {
        if (Object.keys(changes).length === 0) {
          boxes.delete(stack);
        } else {
          boxes.set(stack, changes);
        }
      }),
    setPersonal: (person, parts) =>
      Effect.sync(() => {
        personal.set(person, { ...personal.get(person), ...parts });
      }),
  });
};

/** The dashboard's answer to `request` over `state`, behind `gate`, with the UI state in `uiState`. */
export const serveDashboard = (
  request: Request,
  state: AlchemyState["Service"],
  gate: Gate["Service"] = openGate(),
  uiState: UiState["Service"] = memoryUiState(),
) =>
  alchemyDashboard()
    .pipe(
      Effect.flatMap(({ fetch }) => fetch),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      ),
      Effect.provideService(AlchemyState, state),
      Effect.provideService(Gate, gate),
      Effect.provideService(UiState, uiState),
      Effect.runPromise,
    )
    .then((response) => HttpServerResponse.toWeb(response));

const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

/** An `UndefinedOr` answer of the store: an empty body for a value it does not hold. */
const maybe = (value: unknown) => (value === undefined ? new Response("") : json(value));

/**
 * The store over `stacks`. A path parameter is decoded once, as the store's router does, and a
 * resource's fqn once more, as the store's handler does.
 */
export const mockStateStore =
  (stacks: Readonly<Record<string, Readonly<Record<string, FixtureStage>>>> = FIXTURE_STACKS) =>
  async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (pathname === "/version") {
      return json({ version: SUPPORTED_VERSION });
    }
    if (request.headers.get("authorization") !== `Bearer ${MOCK_TOKEN}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    const [state, stacksPart, stack, stagesPart, stage, resourcesPart, fqn, ...rest] = pathname
      .split("/")
      .slice(1)
      .map(decodeURIComponent);
    if (state !== "state" || stacksPart !== "stacks" || rest.length > 0) {
      return new Response("Not found", { status: 404 });
    }
    if (stack === undefined) {
      return json(Object.keys(stacks));
    }
    const stages = stacks[stack] ?? {};
    if (stagesPart === "stages" && stage === undefined) {
      return json(Object.keys(stages));
    }
    const found = stage === undefined ? undefined : stages[stage];
    if (resourcesPart === "output" && fqn === undefined) {
      return maybe(found?.output);
    }
    if (resourcesPart === "resources") {
      const rows = found?.rows ?? [];
      return fqn === undefined
        ? json(rows.map((row) => row.fqn))
        : maybe(rows.find((row) => row.fqn === decodeURIComponent(fqn)));
    }
    return new Response("Not found", { status: 404 });
  };
