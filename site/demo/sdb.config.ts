import assert from "node:assert/strict"
import { contains, prefix } from "static-db-builder/engine/parquet"
import { workersAssets } from "static-db-builder/host/workers-assets"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import type { Database } from "./src/sdb.generated.ts"

export default {
  source: views(csv({ moma: "./moma.csv", aozora: "./aozora.csv" }), {
    artworks: `
      select ObjectID::integer as id, Title as title, coalesce(Artist, '') as artist, Department as department
      from moma where Title is not null`,
    titles: `
      select distinct lower(Title) as title_key, first(Title order by ObjectID::integer) as title
      from moma where Title is not null group by title_key`,
    // The Japanese demo. A work has one row for each author and translator.
    // The category comes from the first class number, which is the main one.
    works: `
      select "作品ID"::integer as id,
        any_value(trim("作品名" || ' ' || coalesce("副題", ''))) as title,
        coalesce(string_agg(trim("姓" || ' ' || coalesce("名", '')), '、' order by "人物ID") filter ("役割フラグ" = '著者'), '') as author,
        any_value("文字遣い種別") as spelling,
        any_value(case
          when "分類番号" like 'NDC K%' then '児童書'
          when "分類番号" like 'NDC 911%' then '詩歌'
          when "分類番号" like 'NDC 912%' then '戯曲'
          when "分類番号" like 'NDC 913%' then '小説'
          when "分類番号" like 'NDC 914%' then '随筆・評論'
          when "分類番号" like 'NDC 915%' then '日記・紀行'
          when regexp_matches("分類番号", '^NDC 9[2-9]') then '外国文学'
          else 'その他' end) as category
      from aozora group by id`,
    work_titles: `
      select distinct lower("作品名") as title_key, first("作品名" order by "作品ID") as title
      from aozora group by title_key`,
  }),
  indexes: {
    artworks: {
      search: contains("title", { filterBy: "department", normalize: ["nfkc", "lowercase"] }),
    },
    titles: { suggest: prefix("title_key") },
    works: {
      search: contains("title", { filterBy: "category", normalize: ["nfkc", "lowercase"] }),
    },
    work_titles: { suggest: prefix("title_key") },
  },
  host: workersAssets(),
  check: {
    async expect(db: Database) {
      const artworks = await db.artworks.search("lamp", { where: { department: "Painting & Sculpture" } })
      assert(artworks.some(({ title }) => title === "Cat Lamp"), "Cat Lamp is missing")
      const titles = await db.titles.suggest("starry")
      assert(titles.some(({ title }) => title === "Starry Night"), "Starry Night is missing")
      const works = await db.works.search("銀河鉄道", { where: { category: "児童書" } })
      assert(works.some(({ title, author }) => title === "銀河鉄道の夜" && author === "宮沢 賢治"), "銀河鉄道の夜 is missing")
      const workTitles = await db.work_titles.suggest("走れ")
      assert(workTitles.some(({ title }) => title === "走れメロス"), "走れメロス is missing")
    },
  },
}
