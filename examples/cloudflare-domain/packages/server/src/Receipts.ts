import * as Domain from "@alchemy.run/domain";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Signs each command's receipt, so a customer the read refuses now can wait
 * for the write that lets them in. Made on the first deploy and kept in the
 * Stack's state.
 */
export const ReceiptKeyLive = Layer.unwrap(
  Effect.gen(function* () {
    const key = yield* Alchemy.Random("ReceiptKey");
    return Domain.SecretReceiptKey(yield* key.text);
  }),
);
