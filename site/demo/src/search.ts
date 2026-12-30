import { createClient } from "static-db-builder/client"
import { pageKey, pageSize } from "./pages.ts"
import { search, type Rows } from "./sdb.generated.ts"

// Bytes of the index files read since the last call, to show in the page.
let reads: number[] = []

export const takeReads = () => {
  const taken = reads
  reads = []
  return { files: taken.length, bytes: taken.reduce((sum, bytes) => sum + bytes, 0) }
}

const db = await createClient(search, {
  from: import.meta.env.BASE_URL,
  onRead: (_path, bytes) => reads.push(bytes),
})

export type Item = { title: string; details: string[] }
export type SearchPage = { items: Item[]; next?: (signal: AbortSignal) => Promise<SearchPage> }

const artworkItem = ({ title, artist, department }: Rows["artworks"]): Item =>
  ({ title, details: [artist, department] })

export const artworks = {
  browse: async (group: string, page: number) => {
    const rows = await db.artwork_pages.browse(pageKey(group, page))
    return { items: rows.map(artworkItem), total: rows[0]?.total ?? 0 }
  },
  find(text: string, department: string, signal: AbortSignal) {
    const where = department ? { department } : undefined
    type Cursor = Awaited<ReturnType<typeof db.artworks.search.page>>["nextCursor"]
    const load = async (signal: AbortSignal, cursor?: Cursor): Promise<SearchPage> => {
      const { rows, nextCursor, hasMore } = await db.artworks.search.page(text, { where, limit: pageSize, cursor, signal })
      return { items: rows.map(artworkItem), next: hasMore ? signal => load(signal, nextCursor) : undefined }
    }
    return load(signal)
  },
}

const workItem = ({ title, author, category, spelling }: Rows["works"]): Item =>
  ({ title, details: [author, category, spelling] })

export const works = {
  browse: async (group: string, page: number) => {
    const rows = await db.work_pages.browse(pageKey(group, page))
    return { items: rows.map(workItem), total: rows[0]?.total ?? 0 }
  },
  find(text: string, category: string, signal: AbortSignal) {
    const where = category ? { category } : undefined
    type Cursor = Awaited<ReturnType<typeof db.works.search.page>>["nextCursor"]
    const load = async (signal: AbortSignal, cursor?: Cursor): Promise<SearchPage> => {
      const { rows, nextCursor, hasMore } = await db.works.search.page(text, { where, limit: pageSize, cursor, signal })
      return { items: rows.map(workItem), next: hasMore ? signal => load(signal, nextCursor) : undefined }
    }
    return load(signal)
  },
}
