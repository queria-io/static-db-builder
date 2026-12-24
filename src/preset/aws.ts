import { s3 } from "../plugins/host/object-storage/s3.js";
import { dataFolder, type DataFolder } from "./data-folder.js";

/** Searches the files in a folder and serves them from Amazon S3. */
export const aws = ({ data, ...place }: Parameters<typeof s3>[0] & DataFolder) =>
  dataFolder("aws()", s3(place), data);
