import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import DomainReceiptFunctionLive, { DomainReceiptFunction } from "./fixtures/receipt-handler.ts";

/** The cases route answered with something other than 200. */
class CasesRequestFailed extends Data.TaggedError("CasesRequestFailed")<{
  readonly status: number;
}> {}

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: AWS.providers(),
});

const Stack = Alchemy.Stack(
  "DomainReceiptStack",
  { providers: AWS.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const fn = yield* DomainReceiptFunction;
    return { url: fn.functionUrl.as<string>() };
  }).pipe(Effect.provide(DomainReceiptFunctionLive)),
);

// Receipts signed with a KMS HMAC key: a signature is good for its write alone.
describe(
  "Domain receipts signed with KMS",
  { tags: ["provider:aws", "provider:aws:kms", "provider:aws:lambda", "live"] },
  () => {
    const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

    test(
      "a signature checks for the write it signed, and no other",
      Effect.gen(function* () {
        const { url } = yield* stack;
        const found = yield* HttpClient.get(`${url.replace(/\/+$/, "")}/cases`).pipe(
          Effect.flatMap((res) =>
            res.status === 200
              ? res.json
              : Effect.flatMap(res.text, () =>
                  Effect.fail(new CasesRequestFailed({ status: res.status })),
                ),
          ),
          // A fresh function URL and its role's policy take a while to serve.
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 20 }),
        );
        expect(found).toEqual({
          signs: true,
          sameWrite: true,
          laterVersion: false,
          otherStream: false,
          otherKey: false,
          notBase64: false,
        });
      }),
      { timeout: 180_000 },
    );
  },
);
