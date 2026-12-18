import * as Railway from "@alchemy.run/railway";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwaySdk } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import { testName } from "../names.ts";
import { railwayApi } from "./limit.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const verifyLoginSession = Query.fn((code: Railway.LoginSessionCode) =>
  RailwaySdk.loginSessionVerify({ code }),
);

const consumeLoginSession = Query.fn((code: Railway.LoginSessionCode) =>
  RailwaySdk.loginSessionConsume({ code }),
);

const pairingPayload = (url: string) =>
  new URLSearchParams(
    Buffer.from(url.split("?d=")[1]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf8",
    ),
  );

test.provider(
  "create, verify, and cancel a login session",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const code = yield* Railway.provideAnonymousRailway(Railway.createLoginSession());
      // The pairing code can consume the session's token, so it arrives Redacted.
      expect(Redacted.isRedacted(code)).toBe(true);
      expect(Redacted.value(code).length).toBeGreaterThan(0);

      const hostname = testName("alchemy-test");
      const url = Railway.loginSessionUrl(code, { hostname });
      expect(url.startsWith("https://railway.com/cli-login?d=")).toBe(true);
      const payload = pairingPayload(url);
      expect(payload.get("wordCode")).toEqual(Redacted.value(code));
      expect(payload.get("hostname")).toEqual(hostname);

      const verified = yield* Railway.provideAnonymousRailway(
        verifyLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
        ),
      );
      // Verify is a liveness check: true while the pairing session exists,
      // even before the user authorizes in the browser.
      expect(verified).toBe(true);

      const beforeAuth = yield* Railway.provideAnonymousRailway(
        consumeLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(null)),
        ),
      );
      expect(beforeAuth).toBeNull();

      const cancelled = yield* Railway.provideAnonymousRailway(Railway.cancelLoginSession(code));
      expect(cancelled).toBe(true);

      const cancelledAgain = yield* Railway.provideAnonymousRailway(
        Railway.cancelLoginSession(code),
      );
      expect(cancelledAgain).toBe(true);

      const verifiedAfter = yield* Railway.provideAnonymousRailway(
        verifyLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
        ),
      );
      expect(verifiedAfter).toBe(false);

      // A cancelled session no longer exists: consume rejects it with the
      // typed RailwayLoginSessionNotFound (BAD_USER_INPUT "does not exist").
      const consumedAfter = yield* Railway.provideAnonymousRailway(
        Effect.result(consumeLoginSession(code)),
      );
      expect(Result.isFailure(consumedAfter) ? consumedAfter.failure._tag : "consumed").toEqual(
        "RailwayLoginSessionNotFound",
      );

      const polled = yield* Railway.provideAnonymousRailway(
        Effect.result(Railway.pollLoginSessionToken(code)),
      );
      expect(Result.isFailure(polled) ? polled.failure._tag : "token").toEqual(
        "RailwayLoginSessionNotFound",
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:railway", "live"], timeout: 120_000 },
);
