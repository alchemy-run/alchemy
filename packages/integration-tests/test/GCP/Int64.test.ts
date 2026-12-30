import { int64Strings } from "@alchemy.run/gcp/internal/Int64";
import { describe, expect, test } from "@alchemy.run/test";
import * as Redacted from "effect/Redacted";

describe("int64Strings", () => {
  test(
    "turns every bigint into a decimal string and keeps the rest",
    () => {
      const secret = Redacted.make("s");
      const when = new Date(0);
      const bytes = new Uint8Array([1]);
      expect(
        int64Strings({
          id: 1777031138824767043n,
          zero: 0n,
          list: [{ size: 1n }, undefined],
          name: "a",
          missing: undefined,
          secret,
          when,
          bytes,
        }),
      ).toEqual({
        id: "1777031138824767043",
        zero: "0",
        list: [{ size: "1" }, undefined],
        name: "a",
        missing: undefined,
        secret,
        when,
        bytes,
      });
      expect(int64Strings(undefined)).toEqual(undefined);
    },
    { tags: ["unit", "provider:gcp", "local"] },
  );
});
