import { describe, expect, it } from "@alchemy.run/test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import * as Effect from "effect/Effect";
import * as BetterAuthClient from "@/Client.ts";

// A real Better Auth server, answering the client's requests in process.
const server = betterAuth({
  baseURL: "http://localhost:3000",
  emailAndPassword: { enabled: true },
  secret: "test-secret-test-secret-test-secret",
  database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
});

const auth = BetterAuthClient.make({
  baseURL: "http://localhost:3000",
  fetchOptions: { customFetchImpl: (input, init) => server.handler(new Request(input, init)) },
});

describe("BetterAuthClient", { tags: ["unit"] }, () => {
  it.live("succeeds with the call's data", () =>
    Effect.gen(function* () {
      const { user } = yield* auth.signUp.email({
        email: "ada@example.com",
        password: "password1234",
        name: "Ada",
      });
      expect(user.name).toBe("Ada");
    }),
  );

  it.live("fails with Better Auth's error when it answers with one", () =>
    Effect.gen(function* () {
      const error = yield* auth.signIn
        .email({ email: "nobody@example.com", password: "password1234" })
        .pipe(Effect.flip);
      expect(error._tag).toBe("BetterAuthClientError");
      expect(error.status).toBe(401);
      expect(error.code).toBe("INVALID_EMAIL_OR_PASSWORD");
    }),
  );

  it.live("fails without a status when Better Auth can't be reached", () =>
    Effect.gen(function* () {
      const offline = BetterAuthClient.make({
        baseURL: "http://localhost:3000",
        fetchOptions: { customFetchImpl: () => Promise.reject(new TypeError("Failed to fetch")) },
      });
      const error = yield* offline.getSession().pipe(Effect.flip);
      expect(error._tag).toBe("BetterAuthClientError");
      expect(error.status).toBeUndefined();
    }),
  );
});
