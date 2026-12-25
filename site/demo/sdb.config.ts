import assert from "node:assert/strict"
import { contains, prefix } from "static-db-builder/engine/parquet"
import { workersAssets } from "static-db-builder/host/workers-assets"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: views(csv({ moma: "./moma.csv" }), {
    artworks: `
      select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
      from moma where Title is not null`,
    titles: `
      select distinct lower(Title) as title_key, first(Title order by ObjectID::integer) as title
      from moma where Title is not null group by title_key`,
  }),
  indexes: {
    artworks: {
      search: contains("title", { filterBy: "department", normalize: ["nfkc", "lowercase"] }),
    },
    titles: { suggest: prefix("title_key") },
  },
  host: workersAssets(),
  check: {
    async expect(db: Database) {
      const artworks = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })
      assert(artworks.some(({ title }) => title === "Cat Lamp"), "Cat Lamp is missing")
      const titles = await db.titles.suggest("starry")
      assert(titles.some(({ title }) => title === "Starry Night"), "Starry Night is missing")
    },
  },
}
