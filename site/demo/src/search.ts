import { createClient, httpFiles } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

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

type Item = { title: string; details: string[] }

export const artworks = {
  find: async (text: string, department: string): Promise<Item[]> =>
    (await db.artworks.search(text, department ? { where: { department } } : {})).map(
      ({ title, artist, department }) => ({ title, details: [artist, department] }),
    ),
  suggest: (text: string) => db.titles.suggest(text.toLowerCase()),
}

export const works = {
  find: async (text: string, category: string): Promise<Item[]> =>
    (await db.works.search(text, category ? { where: { category } } : {})).map(
      ({ title, author, category, spelling }) => ({ title, details: [author, category, spelling] }),
    ),
  suggest: (text: string) => db.work_titles.suggest(text.toLowerCase()),
}
