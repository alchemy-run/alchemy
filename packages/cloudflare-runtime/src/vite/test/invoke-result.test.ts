import { describe, expect, it } from "vitest";
import { serializeInvokeResult } from "../dev-server.ts";

describe("serializeInvokeResult", () => {
  it("serializes a successful result as JSON", () => {
    expect(JSON.parse(serializeInvokeResult({ result: { code: "x" } }))).toEqual({
      result: { code: "x" },
    });
  });

  // A plugin error with a circular property used to fail serialization, so the
  // Worker never saw the original error (cloudflare/workers-sdk#17541).
  it("keeps an error's serializable properties when another one is circular", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const result = {
      error: {
        message: "Transform failed",
        plugin: "my-plugin",
        stack: "Error: Transform failed",
        cause: circular,
        toJSON() {
          throw new Error("toJSON");
        },
      },
    };
    expect(JSON.parse(serializeInvokeResult(result))).toEqual({
      error: {
        message: "Transform failed",
        plugin: "my-plugin",
        stack: "Error: Transform failed",
      },
    });
  });

  it("rethrows when a result without an error can't be serialized", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => serializeInvokeResult({ result: circular })).toThrow();
  });
});
