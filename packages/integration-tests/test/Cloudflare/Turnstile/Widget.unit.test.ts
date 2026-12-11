import type { CloudflareResolvedCredentials } from "@alchemy.run/cloudflare/Auth/AuthConfig";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import {
  Widget,
  WidgetProvider,
  type WidgetAttributes,
  type WidgetProps,
} from "@alchemy.run/cloudflare/Turnstile/Widget";
import { describe, expect, it } from "@alchemy.run/test";
import { apiTokenCredentials, Credentials } from "@distilled.cloud/cloudflare/Credentials";
import * as Provider from "alchemy/Provider";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// Secret rotation against a canned Turnstile API: the live suite in
// `Widget.test.ts` covers the real endpoint.

const ACCOUNT = "test-account-id";
const SITEKEY = "0x4AAAAAAAtestsitekey";
const WIDGETS_PATH = `/client/v4/accounts/${ACCOUNT}/challenges/widgets`;
const WIDGET_PATH = `${WIDGETS_PATH}/${SITEKEY}`;

const credentials: CloudflareResolvedCredentials = {
  type: "apiToken",
  apiToken: Redacted.make("test-token"),
  accountId: ACCOUNT,
  source: { type: "stored" },
};

/** A widget as the Cloudflare API returns it. */
const wireWidget = (secret: string) => ({
  sitekey: SITEKEY,
  secret,
  name: "signup",
  domains: ["example.com"],
  mode: "managed",
  region: "world",
  bot_fight_mode: false,
  clearance_level: "no_clearance",
  ephemeral_id: false,
  offlabel: false,
  created_on: "2026-01-01T00:00:00Z",
  modified_on: "2026-01-01T00:00:00Z",
});

const props: WidgetProps = { name: "signup", domains: ["example.com"], mode: "managed" };

const attributes = (secretVersion?: number): WidgetAttributes =>
  ({
    sitekey: SITEKEY,
    secret: Redacted.make("old-secret"),
    accountId: ACCOUNT,
    name: "signup",
    domains: ["example.com"],
    mode: "managed",
    region: "world",
    botFightMode: false,
    clearanceLevel: "no_clearance",
    ephemeralId: false,
    offlabel: false,
    createdOn: "2026-01-01T00:00:00Z",
    modifiedOn: "2026-01-01T00:00:00Z",
    // State written before `secretVersion` existed has no such key.
    ...(secretVersion === undefined ? {} : { secretVersion }),
  }) as WidgetAttributes;

/**
 * A Cloudflare API holding one widget whose secret is `old-secret` until it
 * is rotated to `new-secret`. Records each request's method, path and body.
 */
const cloudflare = () => {
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const body = request.body as HttpBody.HttpBody;
      const text = body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "";
      const path = new URL(request.url).pathname;
      requests.push({ method: request.method, path, body: text ? JSON.parse(text) : undefined });
      const routes: Record<string, unknown> = {
        [`GET ${WIDGETS_PATH}`]: [wireWidget("old-secret")],
        [`GET ${WIDGET_PATH}`]: wireWidget("old-secret"),
        [`POST ${WIDGET_PATH}/rotate_secret`]: wireWidget("new-secret"),
        [`POST ${WIDGETS_PATH}`]: wireWidget("created-secret"),
      };
      const result = routes[`${request.method} ${path}`];
      const response =
        result === undefined
          ? new Response(
              JSON.stringify({
                success: false,
                errors: [{ code: 10404, message: "not found" }],
                messages: [],
                result: null,
              }),
              { status: 404, headers: { "content-type": "application/json" } },
            )
          : new Response(
              JSON.stringify({
                success: true,
                errors: [],
                messages: [],
                result,
                // One page of results when listing.
                ...(Array.isArray(result) && {
                  result_info: { page: 1, per_page: 25, count: 1, total_count: 1, total_pages: 1 },
                }),
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
      return HttpClientResponse.fromWeb(request, response);
    }),
  );
  const layer = WidgetProvider().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(CloudflareEnvironment, Effect.succeed(credentials)),
        Layer.succeed(
          Credentials,
          Effect.succeed(apiTokenCredentials({ apiToken: Redacted.make("test-token") })),
        ),
        Layer.succeed(HttpClient.HttpClient, client),
        Layer.succeed(Stack, {
          name: "test",
          stage: "test",
          resources: {},
          bindings: {},
          actions: {},
        }),
        Layer.succeed(Stage, "test"),
      ),
    ),
  );
  return { layer, requests };
};

const reconcile = (news: WidgetProps, output: WidgetAttributes | undefined) =>
  Effect.gen(function* () {
    const provider = yield* Provider.findProvider(Widget);
    return yield* provider.reconcile({
      id: "Widget",
      fqn: "Widget",
      instanceId: "0123456789abcdef0123456789abcdef",
      news,
      olds: output === undefined ? undefined : props,
      output,
      session: undefined as never,
      bindings: [],
    });
  });

describe(
  "Cloudflare.Turnstile.Widget secretVersion",
  { tags: ["unit", "provider:cloudflare", "provider:cloudflare:turnstile", "local"] },
  () => {
    it.live("bumping secretVersion rotates the secret in place", () => {
      const api = cloudflare();
      return Effect.gen(function* () {
        const widget = yield* reconcile({ ...props, secretVersion: 2 }, attributes(1));

        expect(api.requests).toEqual([
          { method: "GET", path: WIDGET_PATH, body: undefined },
          {
            method: "POST",
            path: `${WIDGET_PATH}/rotate_secret`,
            // The old secret stays valid for two hours.
            body: { invalidate_immediately: false },
          },
        ]);
        expect(widget.sitekey).toBe(SITEKEY);
        expect(Redacted.value(widget.secret)).toBe("new-secret");
        expect(widget.secretVersion).toBe(2);
      }).pipe(Effect.provide(api.layer));
    });

    it.live("an unchanged secretVersion does not rotate", () => {
      const api = cloudflare();
      return Effect.gen(function* () {
        const widget = yield* reconcile({ ...props, secretVersion: 2 }, attributes(2));

        expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET ${WIDGET_PATH}`]);
        expect(Redacted.value(widget.secret)).toBe("old-secret");
        expect(widget.secretVersion).toBe(2);
      }).pipe(Effect.provide(api.layer));
    });

    it.live("a widget with no stored secretVersion reports version 1", () => {
      const api = cloudflare();
      return Effect.gen(function* () {
        const provider = yield* Provider.findProvider(Widget);

        // State from before secretVersion existed: no rotation on upgrade.
        const upgraded = yield* reconcile(props, attributes());
        expect(api.requests.map((r) => r.method)).toEqual(["GET"]);
        expect(upgraded.secretVersion).toBe(1);

        const created = yield* reconcile(props, undefined);
        expect(created.secretVersion).toBe(1);

        const read = (output: WidgetAttributes | undefined) =>
          provider.read!({
            id: "Widget",
            fqn: "Widget",
            instanceId: "0123456789abcdef0123456789abcdef",
            olds: props,
            output,
          });
        expect((yield* read(attributes()))?.secretVersion).toBe(1);
        // Adoption reads with no state at all, finding the widget by name.
        expect((yield* read(undefined))?.secretVersion).toBe(1);

        const lookedUp = yield* provider.lookup!({ sitekey: SITEKEY });
        expect(lookedUp?.secretVersion).toBe(1);
      }).pipe(Effect.provide(api.layer));
    });

    it.live("a secretVersion change is an update, never a replace", () => {
      const api = cloudflare();
      return Effect.gen(function* () {
        const provider = yield* Provider.findProvider(Widget);
        const diff = yield* provider.diff!({
          id: "Widget",
          fqn: "Widget",
          instanceId: "0123456789abcdef0123456789abcdef",
          olds: { ...props, secretVersion: 1 },
          news: { ...props, secretVersion: 2 },
          oldBindings: [],
          newBindings: [],
          output: attributes(1),
        });
        expect(diff?.action).not.toBe("replace");
      }).pipe(Effect.provide(api.layer));
    });
  },
);
