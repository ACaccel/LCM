import type { zhTW } from "./zh-TW";

/**
 * The type of a dictionary value with its literal strings widened, so another
 * language can supply different text while keeping every key, nested record,
 * tuple length and function signature of the Traditional Chinese dictionary.
 */
type Widen<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => Widen<R>
    : T extends object
      ? { readonly [K in keyof T]: Widen<T[K]> }
      : T;

/** Everything a UI language provides. */
export type Strings = Widen<typeof zhTW>;
