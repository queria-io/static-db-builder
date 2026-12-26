// Entry of static-db-builder/client: the client that apps read the index with.
export { SdbError, type SdbErrorCode } from "./core/errors.js";
export {
  type Client,
  type ClientOptions,
  createClient,
  loadManifest,
  type Manifest,
} from "./core/client.js";
