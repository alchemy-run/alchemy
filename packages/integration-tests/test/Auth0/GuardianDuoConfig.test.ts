import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { auth0Api } from "./limit.ts";
import { settled } from "./settled.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:guardianduoconfig", "live"];

/** The Duo settings, the secret key unwrapped for comparison. */
const settings = auth0.getFactorDuoSettings({}).pipe(
  Effect.map(({ skey, ...rest }) => ({
    ...rest,
    ...(skey !== undefined && {
      skey: Redacted.isRedacted(skey) ? Redacted.value(skey) : skey,
    }),
  })),
);

// Syntactically valid, obviously fake Duo keys: Auth0 doesn't check them.
const IKEY = "DIALCHEMYTEST0000000";
const SKEY = "alchemy0test0not0a0real0duo0secret000000";

test.provider(
  "configure Duo, rotate the secret key, and restore it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;

      const first = yield* stack.deploy(
        Auth0.GuardianDuoConfig("Duo", {
          ikey: IKEY,
          skey: Redacted.make(SKEY),
          host: "api-00000000.duosecurity.com",
        }),
      );
      expect(first.ikey).toEqual(IKEY);
      expect(first.host).toEqual("api-00000000.duosecurity.com");
      // The secret key is never stored in plain text.
      expect(JSON.stringify(first)).not.toContain(SKEY);
      const changed = { ikey: IKEY, skey: SKEY, host: "api-00000000.duosecurity.com" };
      expect(yield* settled(settings, changed)).toEqual(changed);

      // Rotate the secret key and move the host.
      const rotated = `${SKEY.slice(0, -1)}1`;
      const second = yield* stack.deploy(
        Auth0.GuardianDuoConfig("Duo", {
          ikey: IKEY,
          skey: Redacted.make(rotated),
          host: "api-11111111.duosecurity.com",
        }),
      );
      expect(second.host).toEqual("api-11111111.duosecurity.com");
      const updated = { ikey: IKEY, skey: rotated, host: "api-11111111.duosecurity.com" };
      expect(yield* settled(settings, updated)).toEqual(updated);

      yield* stack.destroy();
      expect(yield* settled(settings, before)).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
