import { gcs } from "../plugins/host/object-storage/gcs.js";
import { dataFolder, type DataFolder } from "./data-folder.js";

/** Searches the files in a folder and serves them from Google Cloud Storage. */
export const googleCloud = ({ data, ...place }: Parameters<typeof gcs>[0] & DataFolder) =>
  dataFolder("googleCloud()", gcs(place), data);
