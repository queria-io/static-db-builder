import { find } from "./search.ts"

const [form] = document.forms
const results = document.getElementById("results")

const read = () => {
  const data = new FormData(form)
  return { text: String(data.get("text")).trim(), department: String(data.get("department")) }
}

const line = (text: string) => {
  const li = document.createElement("li")
  li.textContent = text
  return li
}

const show = async () => {
  const { text, department } = read()
  const artworks = await find(text, department)
  const now = read()
  // Drop the result when the form has changed during the search
  if (now.text !== text || now.department !== department) return
  results?.replaceChildren(...artworks.map(({ title, artist }) => line(`${title}, ${artist}`)))
}

form.addEventListener("input", show)
form.addEventListener("submit", (event) => event.preventDefault())
