import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as turnstile from "@distilled.cloud/cloudflare/turnstile";
import type * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { testName } from "../../names.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const zoneName = "alchemy-test-2.us";

// The scoped API token the test harness mints propagates eventually-
// consistently across Cloudflare's edge — ride out 403 blips
// (`Forbidden`, declared in the distilled error union) on the test's
// own out-of-band verification calls.
const getWidget = (accountId: string, sitekey: string) =>
  turnstile.getWidget({ accountId, sitekey }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Forbidden",
      schedule: Schedule.exponential("500 millis"),
      times: 8,
    }),
  );

const actionOf = (plan: Plan.Plan, fqn: string) => plan.resources[fqn]?.action;

const expectGone = (accountId: string, sitekey: string) =>
  getWidget(accountId, sitekey).pipe(
    Effect.flatMap(() => Effect.fail({ _tag: "WidgetNotDeleted" } as const)),
    // A missing widget surfaces as `WidgetNotFound` (Cloudflare error
    // code 10404) — that's the success condition here.
    Effect.catchTag("WidgetNotFound", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "WidgetNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

test.provider(
  "create and delete a widget with default name",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const widget = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("DefaultWidget", { domains: [zoneName], mode: "managed" }),
      );

      expect(widget.sitekey).toBeDefined();
      expect(Redacted.value(widget.secret)).toBeTruthy();
      expect(widget.accountId).toEqual(accountId);
      expect(widget.domains).toEqual([zoneName]);
      expect(widget.mode).toEqual("managed");
      expect(widget.region).toEqual("world");

      const live = yield* getWidget(accountId, widget.sitekey);
      expect(live.sitekey).toEqual(widget.sitekey);
      expect(live.domains).toEqual([zoneName]);
      expect(live.mode).toEqual("managed");

      yield* stack.destroy();

      yield* expectGone(accountId, widget.sitekey);
    }).pipe(logLevel),
  { tags: ["provider:cloudflare", "provider:cloudflare:turnstile", "live"] },
);

test.provider(
  "update mutable props in place (same sitekey)",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const initial = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("UpdateWidget", {
          name: testName("alchemy-turnstile-update"),
          domains: [zoneName],
          mode: "managed",
        }),
      );

      expect(initial.name).toEqual(testName("alchemy-turnstile-update"));
      expect(initial.mode).toEqual("managed");

      const updated = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("UpdateWidget", {
          name: testName("alchemy-turnstile-update-v2"),
          domains: [zoneName, `${testName("www")}.${zoneName}`],
          mode: "invisible",
        }),
      );

      // Same widget mutated in place — not a replacement.
      expect(updated.sitekey).toEqual(initial.sitekey);
      expect(updated.name).toEqual(testName("alchemy-turnstile-update-v2"));
      expect(updated.mode).toEqual("invisible");
      expect([...updated.domains].sort()).toEqual(
        [zoneName, `${testName("www")}.${zoneName}`].sort(),
      );

      const live = yield* getWidget(accountId, updated.sitekey);
      expect(live.name).toEqual(testName("alchemy-turnstile-update-v2"));
      expect(live.mode).toEqual("invisible");
      expect([...live.domains].sort()).toEqual([zoneName, `${testName("www")}.${zoneName}`].sort());

      // Redeploying identical props is a no-op (still the same widget).
      const noop = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("UpdateWidget", {
          name: testName("alchemy-turnstile-update-v2"),
          domains: [zoneName, `${testName("www")}.${zoneName}`],
          mode: "invisible",
        }),
      );
      expect(noop.sitekey).toEqual(initial.sitekey);

      yield* stack.destroy();

      yield* expectGone(accountId, initial.sitekey);
    }).pipe(logLevel),
  { tags: ["provider:cloudflare", "provider:cloudflare:turnstile", "live"] },
);

test.provider(
  "raising secretVersion rotates the secret in place",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const widgetAt = (props: { secretVersion?: number; invalidatePreviousSecret?: boolean }) =>
        Cloudflare.Turnstile.Widget("RotateWidget", {
          domains: [zoneName],
          mode: "managed",
          ...props,
        });

      yield* stack.destroy();

      const initial = yield* stack.deploy(widgetAt({}));
      expect(initial.secretVersion).toEqual(1);

      const revoked = yield* stack.deploy(
        widgetAt({ secretVersion: 2, invalidatePreviousSecret: true }),
      );
      // Same widget, new secret — not a replacement.
      expect(revoked.sitekey).toEqual(initial.sitekey);
      expect(revoked.secretVersion).toEqual(2);
      expect(Redacted.value(revoked.secret)).not.toEqual(Redacted.value(initial.secret));
      const live = yield* getWidget(accountId, revoked.sitekey);
      expect(reveal(live.secret)).toEqual(Redacted.value(revoked.secret));

      // Redeploying the same version plans nothing.
      expect(
        actionOf(
          yield* stack.plan(widgetAt({ secretVersion: 2, invalidatePreviousSecret: true })),
          "RotateWidget",
        ),
      ).toBe("noop");

      // Lowering the version doesn't rotate; the widget keeps version 2.
      const lowered = yield* stack.deploy(widgetAt({ secretVersion: 1 }));
      expect(lowered.secretVersion).toEqual(2);
      expect(Redacted.value(lowered.secret)).toEqual(Redacted.value(revoked.secret));

      // The previous rotation invalidated its old secret immediately, so it
      // left no grace period and Cloudflare accepts another rotation now.
      const rotated = yield* stack.deploy(widgetAt({ secretVersion: 3 }));
      expect(rotated.sitekey).toEqual(initial.sitekey);
      expect(rotated.secretVersion).toEqual(3);
      expect(Redacted.value(rotated.secret)).not.toEqual(Redacted.value(revoked.secret));
      const liveRotated = yield* getWidget(accountId, rotated.sitekey);
      expect(reveal(liveRotated.secret)).toEqual(Redacted.value(rotated.secret));

      // This rotation kept the previous secret valid for two hours, so
      // Cloudflare refuses another one until they pass.
      const refused = yield* stack
        .deploy(widgetAt({ secretVersion: 4, invalidatePreviousSecret: true }))
        .pipe(Effect.flip);
      expect(String(refused)).toContain("A secret rotation is already in progress");
      const unchanged = yield* getWidget(accountId, initial.sitekey);
      expect(reveal(unchanged.secret)).toEqual(Redacted.value(rotated.secret));

      yield* stack.destroy();

      yield* expectGone(accountId, initial.sitekey);
    }).pipe(logLevel),
  { tags: ["provider:cloudflare", "provider:cloudflare:turnstile", "live"] },
);

test.provider(
  "recreates after out-of-band delete",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      const widget = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("HealWidget", {
          name: testName("alchemy-turnstile-heal"),
          domains: [zoneName],
          mode: "non-interactive",
        }),
      );

      // Delete the widget out-of-band. A redeploy with identical props is a
      // planner no-op, so change a prop to force reconcile — it must observe
      // the widget as missing and recreate it instead of failing on a 404.
      yield* turnstile.deleteWidget({ accountId, sitekey: widget.sitekey }).pipe(
        Effect.retry({
          while: (e) => e._tag === "Forbidden",
          schedule: Schedule.exponential("500 millis"),
          times: 8,
        }),
      );

      const healed = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("HealWidget", {
          name: testName("alchemy-turnstile-heal"),
          domains: [zoneName],
          mode: "managed",
        }),
      );

      expect(healed.sitekey).not.toEqual(widget.sitekey);
      expect(healed.mode).toEqual("managed");
      const live = yield* getWidget(accountId, healed.sitekey);
      expect(live.name).toEqual(testName("alchemy-turnstile-heal"));
      expect(live.mode).toEqual("managed");

      yield* stack.destroy();

      yield* expectGone(accountId, healed.sitekey);
    }).pipe(logLevel),
  { tags: ["provider:cloudflare", "provider:cloudflare:turnstile", "live"] },
);

test.provider(
  "list enumerates the deployed widget",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const widget = yield* stack.deploy(
        Cloudflare.Turnstile.Widget("ListWidget", {
          name: testName("alchemy-turnstile-list"),
          domains: [zoneName],
          mode: "managed",
        }),
      );

      const provider = yield* Provider.findProvider(Cloudflare.Turnstile.Widget);
      const all = yield* provider.list();

      const found = all.find((w) => w.sitekey === widget.sitekey);
      expect(found).toBeDefined();
      expect(found?.name).toEqual(testName("alchemy-turnstile-list"));
      expect(found?.domains).toEqual([zoneName]);
      expect(found?.mode).toEqual("managed");
      // list() hydrates the write-only secret to match the read shape.
      expect(Redacted.value(found!.secret)).toBeTruthy();

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:cloudflare", "provider:cloudflare:turnstile", "live"] },
);

test.provider(
  "a replacement that keeps its name doesn't take the widget it replaces",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const props = {
        name: testName("alchemy-test-replaced-widget"),
        domains: [zoneName],
        mode: "managed" as const,
      };

      yield* stack.destroy();

      const widget = yield* stack.deploy(Cloudflare.Turnstile.Widget("ReplacedWidget", props));

      // Only `region` forces a replacement, and changing it needs an
      // entitlement, so ask `read` what the engine asks it before the create.
      const provider = yield* Provider.findProvider(Cloudflare.Turnstile.Widget);
      const cold = {
        id: "ReplacedWidget",
        fqn: "ReplacedWidget",
        instanceId: "0".repeat(32),
        olds: props,
        output: undefined,
      };
      expect((yield* provider.read!(cold))?.sitekey).toEqual(widget.sitekey);
      expect(yield* provider.read!({ ...cold, previous: widget })).toBeUndefined();

      yield* stack.destroy();

      yield* expectGone(accountId, widget.sitekey);
    }).pipe(logLevel),
  { tags: ["provider:cloudflare", "provider:cloudflare:turnstile", "live"] },
);
