// Entry of static-db-builder/client: the client and the ways it reads files.
export { SdbError, type SdbErrorCode } from "./core/errors.js";
export {
  type Client,
  createClient,
  hostFiles,
  httpFiles,
  httpRange,
  loadManifest,
  type Manifest,
  type Transport,
} from "./core/client.js";
