export type DirectoryOptions = { latencyMs?: number; bytesPerSecond?: number };
/** Layout settings written under tables in the config, by file name. Plugins read the ones they know. */
export type Overrides = Record<
  string,
  { layout: { zstdLevel?: number; directory?: DirectoryOptions; buckets?: number } }
>;
