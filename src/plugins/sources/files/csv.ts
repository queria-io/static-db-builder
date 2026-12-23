import { local, type CsvOptions, type LocalInput } from "./local.js";

export const csv = (input: LocalInput, options: CsvOptions = {}) => local(input, "csv", options);
