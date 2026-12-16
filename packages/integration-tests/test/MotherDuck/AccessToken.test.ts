import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as SDK from "@distilled.cloud/motherduck";
import { fromApiKey } from "@distilled.cloud/motherduck/Credentials";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { findUser, testAccounts } from "./serviceAccounts.ts";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:accesstoken", "live"];

const tokenIds = (username: string) =>
  SDK.listTokens({ username }).pipe(Effect.map(({ tokens }) => tokens.map((t) => t.id)));

/** Who the MCP server says a token signs in as. */
const whoami = (token: Redacted.Redacted<string>) =>
  Mcp.getConnectionInfo({}).pipe(
    Effect.provide(fromApiKey({ token })),
    Effect.map((info) => info.user?.username),
  );

test.provider(
  "a token is minted, authenticates, is replaced on change, and is revoked on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const accounts = yield* testAccounts;
      const username = yield* accounts.claim("token_minted");

      const program = (tokenType?: MotherDuck.AccessTokenType) =>
        Effect.gen(function* () {
          const account = yield* MotherDuck.ServiceAccount("Account", { username });
          const token = yield* MotherDuck.AccessToken("Token", {
            serviceAccount: account.username,
            tokenType,
          });
          return { account, token };
        });

      const { account, token } = yield* stack.deploy(program());
      expect(token.username).toBe(account.username);
      expect(token.tokenType).toBe("read_write");
      expect(token.expiresAt).toBeUndefined();
      expect(yield* tokenIds(account.username)).toEqual([token.id]);

      // The secret signs in as the service account.
      expect((yield* whoami(token.token))?.toLowerCase()).toBe(account.username);

      expect((yield* stack.plan(program())).resources.Token?.action).toBe("noop");

      // A token is immutable: a changed prop mints a new one and revokes the old.
      const replaced = (yield* stack.deploy(program("read_scaling"))).token;
      expect(replaced.id).not.toBe(token.id);
      expect(replaced.tokenType).toBe("read_scaling");
      expect(yield* tokenIds(account.username)).toEqual([replaced.id]);

      // Destroy revokes the token; the account stays.
      yield* stack.destroy();
      expect(yield* tokenIds(account.username)).toEqual([]);
      expect((yield* findUser(account.username))?.id).toBe(account.id);

      yield* accounts.remove(account.username);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "changing the ttl of a token with a pinned name revokes the old one first",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const accounts = yield* testAccounts;
      const username = yield* accounts.claim("token_ttl");
      const name = `alchemy ${accounts.stage} pinned token`;

      const program = (ttl?: number) =>
        Effect.gen(function* () {
          const account = yield* MotherDuck.ServiceAccount("Account", { username });
          const token = yield* MotherDuck.AccessToken("Token", {
            serviceAccount: account.username,
            name,
            ttl,
          });
          return { account, token };
        });

      const { account, token } = yield* stack.deploy(program());
      const second = (yield* stack.deploy(program(3600))).token;
      expect(second.name).toBe(name);
      expect(second.id).not.toBe(token.id);
      expect(second.expiresAt).toBeDefined();
      expect(yield* tokenIds(account.username)).toEqual([second.id]);
      // An hour-long token is not yet due for rotation.
      expect((yield* stack.plan(program(3600))).resources.Token?.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* tokenIds(account.username)).toEqual([]);
      yield* accounts.remove(account.username);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a token is minted for a looked-up service account",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const accounts = yield* testAccounts;
      // The target belongs to another stack, as a lookup's target always should.
      const owner = Core.scratchStack(
        { providers: MotherDuck.providers() },
        "MotherDuckLookupTarget",
      );
      yield* owner.destroy();
      const account = yield* owner.deploy(
        MotherDuck.ServiceAccount("LookupTarget", {
          username: yield* accounts.claim("token_lookup"),
        }),
      );

      const token = yield* stack.deploy(
        MotherDuck.AccessToken("Token", {
          serviceAccount: MotherDuck.ServiceAccount.lookup({ username: account.username }).username,
        }),
      );
      expect(token.username).toBe(account.username);
      expect(yield* tokenIds(account.username)).toEqual([token.id]);

      yield* stack.destroy();
      expect(yield* tokenIds(account.username)).toEqual([]);
      yield* owner.destroy();
      yield* accounts.remove(account.username);
    }),
  { tags, timeout: 120_000 },
);
