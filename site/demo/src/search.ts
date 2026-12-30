import { createClient, httpFiles } from "static-db-builder/client"
import { pageKey } from "./pages.ts"
import { search, type Rows } from "./sdb.generated.ts"

// Bytes of the index files read since the last call, to show in the page.
let reads: number[] = []

export const takeReads = () => {
  const taken = reads
  reads = []
  return { files: taken.length, bytes: taken.reduce((sum, bytes) => sum + bytes, 0) }
}

const files = httpFiles(import.meta.env.BASE_URL)

const db = await createClient(search, {
  files: async (path) => {
    const data = await files(path)
    if (data) reads.push(data.byteLength)
    return data
  },
})

export type Item = { title: string; details: string[] }

const artworkItem = ({ title, artist, department }: Rows["artworks"]): Item =>
  ({ title, details: [artist, department] })

export const artworks = {
  browse: async (group: string, page: number) => {
    const rows = await db.artwork_pages.browse(pageKey(group, page))
    return { items: rows.map(artworkItem), total: rows[0]?.total ?? 0 }
  },
  find: async (text: string, department: string) =>
    (await db.artworks.search(text, department ? { where: { department } } : {})).map(artworkItem),
  suggest: (text: string) => db.titles.suggest(text.toLowerCase()),
}

const workItem = ({ title, author, category, spelling }: Rows["works"]): Item =>
  ({ title, details: [author, category, spelling] })

export const works = {
  browse: async (group: string, page: number) => {
    const rows = await db.work_pages.browse(pageKey(group, page))
    return { items: rows.map(workItem), total: rows[0]?.total ?? 0 }
  },
  find: async (text: string, category: string) =>
    (await db.works.search(text, category ? { where: { category } } : {})).map(workItem),
  suggest: (text: string) => db.work_titles.suggest(text.toLowerCase()),
}
