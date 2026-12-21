import { catalogSource, type SourcePlugin, type Catalog } from "./source.js";

// Prefer the host client's expiry and compatibility checks. Older clients can
// still resolve the fixed catalog through a version record.
export function fdl<S extends { text(key: string): Promise<string | null> }>(
  url: string,
  client: {
    httpStore(url: string): S;
    resolve(store: S, ref: string): Promise<string>;
    readVersion?(store: S, id: string): Promise<{ record: { id: string; created_at: string } }>;
  },
  { version: pinned }: { version?: string } = {},
) {
  const resolve = async (): Promise<Catalog> => {
    const root = url.replace(/\/?$/, "/");
    const store = client.httpStore(root);
    const version = pinned === undefined ? await client.resolve(store, "refs/heads/main") : pinned;
    if (!version) throw Error("Missing FDL version");
    const prefix = `versions/${version}/`;
    let record;
    if (client.readVersion) {
      record = (await client.readVersion(store, version)).record;
    } else {
      if (pinned !== undefined) throw Error("Pinned FDL version requires readVersion");
      const json = await store.text(prefix + "version.json");
      if (!json) throw Error("missing version record");
      record = JSON.parse(json);
    }
    if (record.id !== version) throw Error("FDL version mismatch");
    return {
      catalog: `ducklake:${root}${prefix}metadata.db`,
      version,
      createdAt: record.created_at,
    };
  };
  // Keep the callable resolver for existing consumers.
  const provider: SourcePlugin = {
    async snapshot(ctx) {
      if (!client.readVersion) throw Error("FDL build requires readVersion to check retention");
      return catalogSource(await resolve()).snapshot(ctx);
    },
  };
  return Object.assign(resolve, provider);
}
