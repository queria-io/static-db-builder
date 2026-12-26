import { checkSettings } from "../../../core/settings.js";
import { local, type LocalInput, type Options } from "./local.js";

export const parquet = (input: LocalInput, options: Options = {}) => {
  checkSettings("parquet()", options, ["snapshotDir"]);
  return local(input, "parquet", options);
};
