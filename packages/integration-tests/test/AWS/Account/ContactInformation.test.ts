import * as AWS from "@alchemy.run/aws";
import { ContactInformation } from "@alchemy.run/aws/Account";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as account from "@distilled.cloud/aws/account";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const captureContact = () =>
  account.getContactInformation({}).pipe(
    Effect.map((r) => r.ContactInformation),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(undefined)),
  );

// getContactInformation is eventually consistent after putContactInformation,
// so out-of-band reads poll (bounded) until the expected company name shows.
const captureContactUntil = (expectedCompany: string | undefined) =>
  captureContact().pipe(
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (contact): boolean => contact?.CompanyName?.pipe(Redacted.value) === expectedCompany,
      times: 10,
    }),
  );

// AWS validates the phone number for pattern validity (e.g. NANP numbers
// with an invalid area code like 555, or an exchange starting with 1, are
// rejected with `ValidationException: The specified PhoneNumber is not
// valid`). Reuse the account's current primary-contact phone when one exists
// — it is guaranteed to pass — and fall back to a pattern-valid number.
const FALLBACK_PHONE = "+12025550100";

// The primary contact is an account-global singleton that cannot be deleted.
// This test captures whatever primary contact the account currently has, sets
// its own, updates it, and restores the original in `ensuring` so the account
// is left exactly as it was found.
describe.sequential(
  "Account ContactInformation",
  { tags: ["provider:aws", "provider:aws:account", "live"] },
  () => {
    test.provider(
      "set, update, and restore the primary contact",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const original = yield* captureContact();
          const testPhone = original?.PhoneNumber?.pipe(Redacted.value) ?? FALLBACK_PHONE;

          const restore = Effect.gen(function* () {
            if (original) {
              yield* account.putContactInformation({ ContactInformation: original });
            }
          });

          yield* Effect.gen(function* () {
            const deployContact = (companyName: string) =>
              stack.deploy(
                Effect.gen(function* () {
                  return yield* ContactInformation("PrimaryContact", {
                    fullName: Redacted.make("Alchemy Test"),
                    addressLine1: Redacted.make("123 Any Street"),
                    city: Redacted.make("Seattle"),
                    stateOrRegion: Redacted.make("WA"),
                    postalCode: Redacted.make("98101"),
                    countryCode: Redacted.make("US"),
                    phoneNumber: Redacted.make(testPhone),
                    companyName: Redacted.make(companyName),
                  });
                }),
              );

            const contact = yield* deployContact("Alchemy");
            expect(Redacted.value(contact.fullName)).toBe("Alchemy Test");
            expect(
              contact.companyName === undefined ? undefined : Redacted.value(contact.companyName),
            ).toBe("Alchemy");

            // Out-of-band verification (bounded poll through put→get eventual
            // consistency).
            const live = yield* captureContactUntil("Alchemy");
            expect(live?.FullName?.pipe(Redacted.value)).toBe("Alchemy Test");
            expect(live?.CompanyName?.pipe(Redacted.value)).toBe("Alchemy");

            // Update: the singleton is upserted in place.
            const updated = yield* deployContact("Alchemy Updated");
            expect(
              updated.companyName === undefined ? undefined : Redacted.value(updated.companyName),
            ).toBe("Alchemy Updated");
            const liveUpdated = yield* captureContactUntil("Alchemy Updated");
            expect(liveUpdated?.CompanyName?.pipe(Redacted.value)).toBe("Alchemy Updated");

            // Destroy is a no-op — AWS does not allow deleting the primary
            // contact, so the last value stays in place.
            yield* stack.destroy();
            const after = yield* captureContactUntil("Alchemy Updated");
            expect(after?.FullName?.pipe(Redacted.value)).toBe("Alchemy Test");
          }).pipe(Effect.ensuring(restore.pipe(Effect.orDie)));

          // Confirm restoration matches the captured original (bounded poll
          // through put→get eventual consistency).
          const restored = yield* captureContact().pipe(
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (contact): boolean =>
                contact?.FullName?.pipe(Redacted.value) ===
                original?.FullName?.pipe(Redacted.value),
              times: 10,
            }),
          );
          expect(restored?.FullName?.pipe(Redacted.value)).toBe(
            original?.FullName?.pipe(Redacted.value),
          );
        }),
      { timeout: 120_000 },
    );
  },
);
