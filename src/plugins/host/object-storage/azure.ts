import { createHash } from "node:crypto";
import type { HostPlugin } from "../../../core/host.js";
import { objectStorage } from "./plugin.js";
import { matchEtag, openStorage, secret, uploadLimit } from "./storage.js";

/** Azure Blob Storage. sdb deploy reads AZURE_STORAGE_SAS_TOKEN. */
export const azureBlob = ({
  account,
  container,
  prefix,
  endpoint = `https://${account}.blob.core.windows.net`,
  latencyMs,
}: {
  account: string;
  container: string;
  /** Directory inside the container, such as "items/". */
  prefix?: string;
  endpoint?: string;
  latencyMs?: number | null;
}): HostPlugin => ({
  ...objectStorage({ latencyMs }),
  maxFile: uploadLimit,
  storage: () => {
    if (!/^[a-z0-9]{3,24}$/.test(account)) throw Error("Invalid account " + JSON.stringify(account));
    if (!/^[a-z0-9$-]+$/.test(container))
      throw Error("Invalid container " + JSON.stringify(container));
    const sas = secret("AZURE_STORAGE_SAS_TOKEN").replace(/^\?/, "");
    const root = `${endpoint.replace(/\/$/, "")}/${container}`;
    return openStorage({
      bucket: "container " + container,
      endpoint,
      prefix,
      url: (path, query) => (query ? `${root}?${query}` : `${root}/${path}`),
      // The signature is part of the address, so add it last to keep it out of errors.
      send: (url, init) =>
        fetch(url + (url.includes("?") ? "&" : "?") + sas, {
          ...init,
          headers: { ...init.headers, "x-ms-version": "2021-12-02" },
        }),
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
    });
  },
});
