// effect/Brand
import * as Option from "./Option.ts";
import * as Result from "./Result.ts";

// Why a value is not of a brand. The library gives an error that says which check it
// failed: here it is its tag alone, which is all code that holds one may read of it.
const refused = () => ({ _tag: "BrandError", name: "BrandError" });

export function nominal() {
  return Internal.callable((input) => input, {
    option: (input) => Option.some(input),
    result: (input) => Result.succeed(input),
    is: (_) => true,
  });
}
export function check(...checks) {
  const optic = Optic.id().check(...checks);
  const is = (input) => Result.isSuccess(optic.getResult(input));
  return Internal.callable(
    (input) => {
      if (!is(input)) {
        throw new Error("a value that is not of the brand");
      }
      return input;
    },
    {
      option: (input) => (is(input) ? Option.some(input) : Option.none()),
      result: (input) => (is(input) ? Result.succeed(input) : Result.fail(refused())),
      is,
      checks,
    },
  );
}
export function make(filter) {
  return check((input) => {
    const out = filter(input);
    return out === undefined || out === true;
  });
}
export function all(...brands) {
  const checks = brands.flatMap((brand) => brand.checks ?? []);
  return checks.length > 0 ? check(...checks) : nominal();
}
