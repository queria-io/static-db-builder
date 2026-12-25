import { find, suggest, takeReads } from "./search.ts"

const text = {
  en: {
    title: "Title",
    department: "Department",
    all: "All departments",
    status: (count: string, files: number, size: string) =>
      `Artworks: ${count}. Files read: ${files} (${size}).`,
    failed: "The search failed. Reload the page and try again.",
  },
  ja: {
    title: "題名",
    department: "部門",
    all: "すべての部門",
    status: (count: string, files: number, size: string) =>
      `作品: ${count} 件。読んだファイル: ${files} 個（${size}）。`,
    failed: "検索できませんでした。ページを読み込み直して、もう一度試してください。",
  },
}

const lang = new URLSearchParams(location.search).get("lang") === "ja" ? "ja" : "en"
const t = text[lang]

const form = document.querySelector("form")!
const input = form.querySelector("input")!
const select = form.querySelector("select")!
const titles = document.querySelector("datalist")!
const status = document.querySelector("#status")!
const list = document.querySelector("ul")!

const size = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

const item = ({ title, artist, department }: { title: string; artist: string; department: string }) => {
  const li = document.createElement("li")
  const strong = document.createElement("strong")
  strong.textContent = title
  li.append(strong, [artist, department].filter(Boolean).join(", "))
  return li
}

let latest = 0

const show = async () => {
  const current = ++latest
  const value = input.value.trim()
  const [artworks, options] = await Promise.all([find(value, select.value), suggest(value)])
  if (current !== latest) return
  titles.replaceChildren(...options.map(({ title }) => new Option(title)))
  list.replaceChildren(...artworks.slice(0, 20).map(item))
  const { files, bytes } = takeReads()
  status.textContent = value.length < 2 ? "" : t.status(artworks.length.toLocaleString(lang), files, size(bytes))
}

const run = () =>
  show().catch((error) => {
    console.error(error)
    status.textContent = t.failed
  })

// In the docs, follow the light or dark theme that the reader picked there.
const docs = parent.document.documentElement
const followTheme = () => {
  document.documentElement.style.colorScheme = docs.dataset.theme === "dark" ? "dark" : "light"
}
if (parent !== window) {
  followTheme()
  new MutationObserver(followTheme).observe(docs, { attributes: true })
}

document.documentElement.lang = lang
input.placeholder = "starry night"
input.setAttribute("aria-label", t.title)
select.setAttribute("aria-label", t.department)
select.options[0].text = t.all
form.addEventListener("input", run)
form.addEventListener("submit", (event) => event.preventDefault())
input.value = "starry night"
run()
