import { checkSettings } from "../../../core/settings.js";
import { local, type CsvOptions, type LocalInput } from "./local.js";

export const csv = <const I extends LocalInput>(input: I, options: CsvOptions<I> = {}) => {
  checkSettings("csv()", options, ["types", "snapshotDir"]);
  return local(input, "csv", options);
};
