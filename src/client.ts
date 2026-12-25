// Entry of static-db-builder/client: the client and the ways it reads files.
export {
  type Client,
  createClient,
  httpFiles,
  httpRange,
  loadManifest,
  type Manifest,
  type Transport,
} from "./core/client.js";
