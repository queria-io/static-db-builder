import { createClient } from "static-db-builder/client";
import { search } from "./sdb.config.ts";

const db = await createClient(search, { files: async () => null });
const title: string = (await db.items.byId("1"))[0].title;
// @ts-expect-error byId takes a string
await db.items.byId(1);
// @ts-expect-error the source is not part of the app's declaration
search.source;
console.log(title);
