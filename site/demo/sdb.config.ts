import assert from "node:assert/strict"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"
import { workersAssets } from "static-db-builder/host/workers-assets"
import { csv } from "static-db-builder/source/csv"
import { views } from "static-db-builder/source/views"
import type { Database } from "./src/sdb.generated.ts"
import { pageKey, pageSize } from "./src/pages.ts"

// Each work belongs to two lists: the full collection and its group.
const pages = (table: string, group: string) => `
  select * exclude (group_name, row_num),
    group_name || ':' || (row_num // ${pageSize} + 1) as page_key
  from (
    select *, (row_number() over (partition by group_name order by id) - 1) as row_num,
      count(*) over (partition by group_name)::integer as total
    from (select *, unnest(['', ${group}]) as group_name from ${table})
  )`

const collections = views(csv({ moma: "./moma.csv", aozora: "./aozora.csv" }), {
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
})

export default {
  source: views(collections, {
    artwork_pages: pages("artworks", "department"),
    work_pages: pages("works", "category"),
  }),
  indexes: {
    artwork_pages: { browse: exact("page_key", { order: ["id"] }) },
    work_pages: { browse: exact("page_key", { order: ["id"] }) },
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
      for (const [index, group] of [[db.artwork_pages, "Film"], [db.work_pages, "児童書"]] as const) {
        const first = await index.browse(pageKey("", 1))
        const second = await index.browse(pageKey("", 2))
        assert.equal(first.length, pageSize)
        assert.equal(second.length, pageSize)
        assert(first[pageSize - 1].id < second[0].id)
        assert.equal(new Set([...first, ...second].map(row => row.id)).size, 2 * pageSize)
        const total = first[0].total
        const last = await index.browse(pageKey("", Math.ceil(total / pageSize)))
        assert.equal(last.length, total % pageSize || pageSize)
        const filtered = await index.browse(pageKey(group, 1))
        assert.equal(filtered.length, pageSize)
        assert(filtered.every(row => ("department" in row ? row.department : row.category) === group))
      }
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
