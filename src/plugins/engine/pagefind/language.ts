import type { Normalize } from "../../../core/normalize.js";

/**
 * How to handle one language in word searches. The app needs only `tag` and `normalize`.
 * Everything else runs in the build, so dictionaries are never sent to the app.
 */
export type Language = {
  /** Language tag for the search engine, such as "ja". */
  readonly tag: string;
  /** Applied to the stored text and to the search text. */
  readonly normalize: Normalize;
  /** Raise the version when the same text and settings can give other answers. */
  readonly rules: { readonly name: string; readonly version: number };
  /** Called once per index. */
  prepare(): Promise<{
    /** Other spellings of the words in a normalized text. They are added to the index. */
    spellings(text: string): string[];
    /** Written to the manifest, to tell how the index was made. */
    record: Record<string, string | number | boolean>;
  }>;
  /** The call that made this value, so that sdb benchmark can show how to adopt it. */
  readonly code?: { module: string; name: string; text: string } | undefined;
};
