import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
