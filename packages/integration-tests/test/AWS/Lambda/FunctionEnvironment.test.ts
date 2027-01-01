import { lambdaEnvironmentSize, validateLambdaEnvironment } from "@alchemy.run/aws/Lambda/Function";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

describe(
  "Lambda environment budget",
  { tags: ["unit", "provider:aws", "provider:aws:lambda", "local"] },
  () => {
    it("counts UTF-8, escaped characters and the compact JSON punctuation", () => {
      // {"AA":"é","BB":"\n\""} has 23 UTF-8 bytes.
      expect(lambdaEnvironmentSize({ AA: "é", BB: '\n"' })).toBe(23);
    });

    it.effect("accepts 4096 bytes and rejects one more without disclosing values", () =>
      Effect.gen(function* () {
        const token = "private-token";
        const value = token.padEnd(4087, "x");
        yield* validateLambdaEnvironment({ AA: value });
        const error = yield* Effect.flip(validateLambdaEnvironment({ AA: value + "x" }));
        expect(error).toMatchObject({
          _tag: "LambdaEnvironmentTooLarge",
          sizeBytes: 4097,
          limitBytes: 4096,
          largestEntries: [{ key: "AA", bytes: 4095 }],
        });
        expect(error.message).toContain("AA");
        expect(error.message).not.toContain(token);
        expect(JSON.stringify(error)).not.toContain(token);
      }),
    );

    it.effect("respects a lower budget and reports the largest keys first", () =>
      Effect.gen(function* () {
        const variables = { AA: "x", LARGE: "⚙" };
        yield* validateLambdaEnvironment(variables, 24);
        const error = yield* Effect.flip(validateLambdaEnvironment(variables, 23));
        expect(error).toMatchObject({
          limitBytes: 23,
          sizeBytes: 24,
          largestEntries: [
            { key: "LARGE", bytes: 13 },
            { key: "AA", bytes: 8 },
          ],
        });
      }),
    );

    it.effect("rejects invalid budgets including an attempt to raise the AWS limit", () =>
      Effect.gen(function* () {
        for (const limit of [0, -1, 10.5, NaN, Infinity, 4097]) {
          const error = yield* Effect.flip(validateLambdaEnvironment({}, limit));
          expect(error._tag).toBe("LambdaFunctionInvalidProps");
          expect(error.message).toContain("maxEnvironmentBytes");
        }
      }),
    );
  },
);
