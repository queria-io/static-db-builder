// Selected at bundle time with the sdb-json condition.
export const supportsParquet = false;
function unsupported(): never {
  throw Error("This reader supports JSON only. Remove the sdb-json condition to read Parquet.");
}
export const decompress = unsupported;
export const parquetReadObjects = unsupported;
export const parquetMetadata = unsupported;
