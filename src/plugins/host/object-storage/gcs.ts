import { checkSettings } from "../../../core/settings.js";
import { createHash } from "node:crypto";
import type { HostPlugin } from "../../../core/host.js";
import { issue, issued, renewed } from "./credentials.js";
import { objectStorage } from "./plugin.js";
import { openStorage, secret, uploadLimit } from "./storage.js";

/** The token in the environment, or tokens of the service account that runs the code. */
function accessToken(): () => Promise<string> {
  const variable = "GOOGLE_OAUTH_ACCESS_TOKEN";
  if (process.env[variable]) {
    const token = secret(variable);
    return async () => token;
  }
  const name = "the metadata server of Google Cloud";
  const server = process.env.GCE_METADATA_HOST || "metadata.google.internal";
  return renewed(async () => {
    const found = await issue(
      name,
      `http://${server}/computeMetadata/v1/instance/service-accounts/default/token`,
      { "Metadata-Flavor": "Google" },
    ).catch((error) => {
      throw Error(`${error.message}. Outside Google Cloud, set the environment variable ${variable}`);
    });
    return issued(name, found.access_token, Date.now() + Number(found.expires_in) * 1000);
  });
}

/**
 * Google Cloud Storage. Uses GOOGLE_OAUTH_ACCESS_TOKEN. Without it, uses the service account of the
 * code in Cloud Run and other places in Google Cloud.
 */
export const gcs = (options: {
  bucket: string;
  /** Directory inside the bucket, such as "items/". */
  prefix?: string;
  endpoint?: string;
}): HostPlugin => {
  checkSettings("gcs()", options, ["bucket", "prefix", "endpoint"]);
  const { bucket, prefix, endpoint = "https://storage.googleapis.com" } = options;
  return {
    ...objectStorage(),
    maxFile: uploadLimit,
    storage: (use) => {
      if (!/^[\w.-]+$/.test(bucket)) throw Error("Invalid bucket " + JSON.stringify(bucket));
      const token = accessToken();
      const root = `${endpoint.replace(/\/$/, "")}/${bucket}`;
      // The XML API is close to S3, but conditions on uploads use the generation of the object.
      return openStorage({
        bucket: "bucket " + bucket,
        endpoint,
        prefix,
        url: (path, query) => (query ? `${root}?${query}` : `${root}/${path}`),
        authorize: async () => {
          const Authorization = "Bearer " + (await token());
          return (url, init) => fetch(url, { ...init, headers: { ...init.headers, Authorization } });
        },
        upload: (data) => ({ "Content-MD5": createHash("md5").update(data).digest("base64") }),
        condition: (expected) => ({ "x-goog-if-generation-match": expected ?? "0" }),
        etag: (headers) => headers.get("x-goog-generation"),
      }, use);
    },
  };
};
