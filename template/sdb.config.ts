import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
  },
}
