import { r2 } from "../plugins/host/object-storage/r2.js";
import { dataFolder, type DataFolder } from "./data-folder.js";

/** Searches the files in a folder and serves them from Cloudflare R2. */
export const cloudflare = ({ data, ...place }: Parameters<typeof r2>[0] & DataFolder) =>
  dataFolder("cloudflare()", r2(place), data);
