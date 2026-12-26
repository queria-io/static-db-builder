// Entry of static-db-builder/client: the client and the ways it reads files.
export { SdbError, type SdbErrorCode } from "./core/errors.js";
export {
  type Client,
  createClient,
  hostFiles,
  httpFiles,
  loadManifest,
  type Manifest,
  r2Files,
  type Transport,
} from "./core/client.js";
