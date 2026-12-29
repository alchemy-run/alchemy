import { ProfileStore } from "alchemy/Auth/Profile";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** `ANTHROPIC_API_KEY`, from the Anthropic login of the profile the run uses. */
export const AnthropicProfileKey = Layer.effect(
  ConfigProvider.ConfigProvider,
  Effect.gen(function* () {
    const below = yield* ConfigProvider.ConfigProvider;
    const store = yield* ProfileStore;
    const { name } = yield* store.current;
    const profile = yield* store.getProfile(name);
    const login = Object.entries(profile?.providers ?? {}).find(
      ([provider]) => provider.toLowerCase() === "anthropic",
    )?.[1] as { readonly apiKey?: string } | undefined;
    return login?.apiKey === undefined
      ? below
      : ConfigProvider.orElse(
          ConfigProvider.fromUnknown({ ANTHROPIC_API_KEY: login.apiKey }),
          below,
        );
  }),
);
