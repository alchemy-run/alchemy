// effect/SchemaTransformation
//
// A way to read a value and a way to write it back, held together: what
// `Schema.decodeTo(to, transformation)` is given.
import * as SchemaGetter from "./SchemaGetter.ts";

export const isTransformation = (u) => Internal.is(u, "Transformation");
export const transform = (options) =>
  Internal.make("Transformation", {
    decode: SchemaGetter.transform(options.decode),
    encode: SchemaGetter.transform(options.encode),
  });
export const makeTransformation = (options) =>
  isTransformation(options)
    ? options
    : Internal.make("Transformation", { decode: options.decode, encode: options.encode });
export const passthrough = () =>
  Internal.make("Transformation", {
    decode: SchemaGetter.passthrough(),
    encode: SchemaGetter.passthrough(),
  });
export const passthroughSupertype = () => passthrough();
export const passthroughSubtype = () => passthrough();
