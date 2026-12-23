import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const inviteStatus = (inviteId: string) =>
  organizations.getInvite({ invite_id: inviteId }).pipe(
    Effect.map((invite): string | undefined => invite.status),
    Effect.catchTag("NotFound", () => Effect.undefined),
    Anthropic.asAdmin,
  );

// Deploying an invite emails a real person, so the lifecycle runs only with
// an address to send to: ANTHROPIC_TEST_INVITE_EMAIL, an inbox you own that
// is not yet a member of the organization.
const email = process.env.ANTHROPIC_TEST_INVITE_EMAIL ?? "";

test.provider.skipIf(email === "")(
  "invite someone, replace the invite when the role changes, and withdraw it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (role: Anthropic.InviteRole) =>
        Effect.gen(function* () {
          return yield* Anthropic.Invite("Invited", { email, role });
        });

      const invite = yield* stack.deploy(program("user"));
      expect(invite.inviteId).toMatch(/^invite_/);
      expect(invite.email).toBe(email);
      expect(invite.role).toBe("user");
      expect(invite.status).toBe("pending");
      expect(yield* inviteStatus(invite.inviteId)).toBe("pending");

      // Unchanged props plan nothing, and send no second email.
      const plan = yield* stack.plan(program("user"));
      expect(plan.resources.Invited?.action).toBe("noop");

      // An invite cannot be edited: a new role withdraws it and sends another.
      const replaced = yield* stack.deploy(program("developer"));
      expect(replaced.inviteId).not.toBe(invite.inviteId);
      expect(replaced.role).toBe("developer");
      expect(yield* inviteStatus(invite.inviteId)).not.toBe("pending");

      yield* stack.destroy();
      expect(yield* inviteStatus(replaced.inviteId)).not.toBe("pending");
    }),
  { tags: ["provider:anthropic", "live"], timeout: 120_000 },
);

// Runs everywhere: the Admin API refuses to invite an admin, and says so
// with a typed error rather than sending anything.
test.provider(
  "refuses an address that is not an email, without sending anything",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations
        .createInvite({ email: "not-an-address", role: "user" })
        .pipe(
          Effect.as("sent"),
          Effect.catchTag("BadRequest", (error) => Effect.succeed(error._tag)),
          Anthropic.asAdmin,
        );
      expect(refused).toBe("BadRequest");
    }),
  { tags: ["provider:anthropic", "live"], timeout: 60_000 },
);
