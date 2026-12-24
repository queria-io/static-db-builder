import { azureBlob } from "../plugins/host/object-storage/azure.js";
import { dataFolder, type DataFolder } from "./data-folder.js";

/** Searches the files in a folder and serves them from Azure Blob Storage. */
export const azure = ({ data, ...place }: Parameters<typeof azureBlob>[0] & DataFolder) =>
  dataFolder("azure()", azureBlob(place), data);
