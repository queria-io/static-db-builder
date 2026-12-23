import { local, type LocalInput, type Options } from "./local.js";

export const parquet = (input: LocalInput, options: Options = {}) =>
  local(input, "parquet", options);
