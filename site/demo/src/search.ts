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

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, department ? { where: { department } } : {})

export const suggest = async (text: string) =>
  text.length < 2 ? [] : (await db.titles.suggest(text.toLowerCase())).slice(0, 8)
