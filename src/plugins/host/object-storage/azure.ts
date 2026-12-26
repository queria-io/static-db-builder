import { createHash } from "node:crypto";
import type { HostPlugin } from "../../../core/host.js";
import { issue, issued, renewed } from "./credentials.js";
import { objectStorage } from "./plugin.js";
import { matchEtag, openStorage, secret, uploadLimit } from "./storage.js";

/** Tokens of the managed identity in Azure Functions, App Service, and Container Apps. */
function managedIdentity(endpoint: string): () => Promise<string> {
  const name = "the managed identity of Azure";
  const url = new URL(endpoint);
  url.searchParams.set("resource", "https://storage.azure.com/");
  url.searchParams.set("api-version", "2019-08-01");
  // Selects one of the identities that the user assigned. Without it, the system assigned one.
  if (process.env.AZURE_CLIENT_ID) url.searchParams.set("client_id", process.env.AZURE_CLIENT_ID);
  const headers = { "X-IDENTITY-HEADER": process.env.IDENTITY_HEADER ?? "" };
  return renewed(async () => {
    const found = await issue(name, url.href, headers);
    return issued(name, found.access_token, Number(found.expires_on) * 1000);
  });
}

/**
 * Azure Blob Storage. Uses AZURE_STORAGE_SAS_TOKEN. Without it, uses the managed identity of the
 * code in Azure Functions, App Service, and Container Apps.
 */
export const azureBlob = ({
  account,
  container,
  prefix,
  endpoint = `https://${account}.blob.core.windows.net`,
}: {
  account: string;
  container: string;
  /** Directory inside the container, such as "items/". */
  prefix?: string;
  endpoint?: string;
}): HostPlugin => ({
  ...objectStorage(),
  maxFile: uploadLimit,
  storage: (use) => {
    if (!/^[a-z0-9]{3,24}$/.test(account)) throw Error("Invalid account " + JSON.stringify(account));
    if (!/^[a-z0-9$-]+$/.test(container))
      throw Error("Invalid container " + JSON.stringify(container));
    const variable = "AZURE_STORAGE_SAS_TOKEN";
    const identity = !process.env[variable] && process.env.IDENTITY_ENDPOINT;
    const token = identity ? managedIdentity(identity) : undefined;
    const sas = token ? "" : secret(variable).replace(/^\?/, "");
    const root = `${endpoint.replace(/\/$/, "")}/${container}`;
    return openStorage({
      bucket: "container " + container,
      endpoint,
      prefix,
      url: (path, query) => (query ? `${root}?${query}` : `${root}/${path}`),
      authorize: async () => {
        const headers: Record<string, string> = { "x-ms-version": "2021-12-02" };
        if (token) headers.Authorization = "Bearer " + (await token());
        // The signature is part of the address, so add it last to keep it out of errors.
        const signed = (url: string) => (sas ? url + (url.includes("?") ? "&" : "?") + sas : url);
        return (url, init) =>
          fetch(signed(url), { ...init, headers: { ...init.headers, ...headers } });
      },
      upload: (data) => ({
        "x-ms-blob-type": "BlockBlob",
        "Content-MD5": createHash("md5").update(data).digest("base64"),
      }),
      condition: matchEtag,
      etag: (headers) => headers.get("etag"),
      list: {
        query: { restype: "container", comp: "list" },
        entry: "Blob",
        key: "Name",
        size: "Content-Length",
        next: "NextMarker",
        after: "marker",
      },
      missing: "ContainerNotFound",
    }, use);
  },
});
