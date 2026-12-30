// effect/SchemaGetter
//
// What reads one side of a transformation from the other. Here it is the function it was
// made of, which a schema of the engine calls with the value: the rest of the module, which
// reads keys that are left out and fails with an issue, is not followed.
export const transform = (f) => Internal.make("Getter", { run: f });
export const passthrough = () => transform((value) => value);
export const passthroughSupertype = () => passthrough();
export const passthroughSubtype = () => passthrough();
