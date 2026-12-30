import { pageSize } from "./pages.ts"
import { type Item, type SearchPage, artworks, takeReads, works } from "./search.ts"

const demos = {
  en: {
    data: artworks,
    example: "starry night",
    title: "Title",
    group: "Department",
    all: "All departments",
    groups: [
      "Architecture & Design",
      "Architecture & Design - Image Archive",
      "Drawings & Prints",
      "Film",
      "Fluxus Collection",
      "Media and Performance",
      "Painting & Sculpture",
      "Photography",
    ],
    prev: "Previous",
    next: "Next",
    page: "Page number",
    hint: "Enter at least two characters to search.",
    loading: "Loading…",
    status: (range: string, count: string | undefined, files: number, size: string) => {
      const summary = count === undefined ? `Showing ${range}` : `${range ? range + " of " : ""}${count} ${count === "1" ? "artwork" : "artworks"}`
      return `${summary} · ${files} ${files === 1 ? "file" : "files"} read (${size})`
    },
    failed: "The search failed. Reload the page and try again.",
    source: "Data: The Museum of Modern Art collection (CC0)",
    sourceUrl: "https://github.com/MuseumofModernArt/collection",
  },
  ja: {
    data: works,
    example: "銀河鉄道",
    title: "題名",
    group: "分類",
    all: "すべての分類",
    groups: ["小説", "随筆・評論", "詩歌", "戯曲", "日記・紀行", "児童書", "外国文学", "その他"],
    prev: "前へ",
    next: "次へ",
    page: "ページ番号",
    hint: "題名は 2 文字以上で検索できます。",
    loading: "読み込み中…",
    status: (range: string, count: string | undefined, files: number, size: string) => {
      const summary = count === undefined ? `${range} 件を表示` : `${count} 件${range ? "中 " + range + " 件を表示" : ""}`
      return `${summary} · 読み取り ${files} ファイル（${size}）`
    },
    failed: "検索に失敗しました。ページを再読み込みして、もう一度お試しください。",
    source: "データ: 青空文庫の作品一覧（CC BY 4.0）を加工",
    sourceUrl: "https://www.aozora.gr.jp/",
  },
}

const lang = new URLSearchParams(location.search).get("lang") === "ja" ? "ja" : "en"
const t = demos[lang]

const form = document.querySelector<HTMLFormElement>("#filters")!
const pages = document.querySelector<HTMLFormElement>("#pages")!
const prev = pages.querySelector<HTMLButtonElement>("#prev")!
const next = pages.querySelector<HTMLButtonElement>("#next")!
const pageInput = pages.querySelector("input")!
const pageCount = pages.querySelector("span")!
const input = form.querySelector("input")!
const select = form.querySelector("select")!
const titles = document.querySelector("datalist")!
const status = document.querySelector("#status")!
const list = document.querySelector("ul")!

const size = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

const item = ({ title, details }: Item) => {
  const li = document.createElement("li")
  const strong = document.createElement("strong")
  strong.textContent = title
  li.append(strong, details.filter(Boolean).join(lang === "ja" ? " / " : ", "))
  return li
}

let current: AbortController | undefined
let page = 1
let matches: Item[] = []
let loadNext: SearchPage["next"]
const format = (n: number) => n.toLocaleString(lang)

const show = async (target: number, signal: AbortSignal) => {
  const value = input.value.trim()
  const offset = (target - 1) * pageSize
  prev.disabled = next.disabled = pageInput.disabled = true
  status.textContent = t.loading
  if (Array.from(value).length === 1) {
    list.replaceChildren()
    pages.hidden = true
    status.textContent = t.hint
    return
  }

  let items: Item[]
  let total: number | undefined
  if (value) {
    // Keep visited pages for back navigation and only the latest cursor.
    if (offset >= matches.length) {
      const result = await (loadNext ? loadNext(signal) : t.data.find(value, select.value, signal))
      if (signal.aborted) return
      matches.push(...result.items)
      // Suggest titles from the current results without fetching a second index.
      const suggestions = new Set(matches.slice(0, pageSize).map(item => item.title))
      titles.replaceChildren(...[...suggestions].slice(0, 8).map(title => new Option(title)))
      loadNext = result.next
    }
    items = matches.slice(offset, offset + pageSize)
    if (!loadNext) total = matches.length
  } else {
    const result = await t.data.browse(select.value, target)
    if (signal.aborted) return
    items = result.items
    total = result.total
  }

  page = target
  const last = total === undefined ? undefined : Math.ceil(total / pageSize)
  pages.hidden = last !== undefined && last <= 1
  prev.disabled = page === 1
  next.disabled = last !== undefined && page >= last
  pageInput.disabled = false
  pageInput.value = String(page)
  pageInput.max = String(last ?? Math.ceil(matches.length / pageSize))
  pageCount.textContent = last === undefined ? "" : "/ " + format(last)
  list.replaceChildren(...items.map(item))
  const { files, bytes } = takeReads()
  const range = items.length ? `${format(offset + 1)}–${format(offset + items.length)}` : ""
  status.textContent = t.status(range, total === undefined ? undefined : format(total), files, size(bytes))
  window.scrollTo(0, 0)
}

const run = (target: number) => {
  const previous = current
  current = new AbortController()
  const { signal } = current
  // Let the new query join any dictionary reads it still needs.
  show(target, signal).catch((error) => {
    if (signal.aborted) return
    console.error(error)
    list.replaceChildren()
    pages.hidden = true
    status.textContent = t.failed
  })
  previous?.abort()
}

// In the docs, follow the light or dark theme that the reader picked there.
const docs = parent.document.documentElement
const followTheme = () => {
  document.documentElement.style.colorScheme = docs.dataset.theme === "dark" ? "dark" : "light"
}
if (parent !== window) {
  followTheme()
  new MutationObserver(followTheme).observe(docs, { attributes: true })
} else {
  // The docs page names the source. The demo on its own page needs it too.
  const link = document.createElement("a")
  link.href = t.sourceUrl
  link.textContent = t.source
  const source = document.createElement("p")
  source.append(link)
  document.body.append(source)
}

document.documentElement.lang = lang
input.placeholder = t.example
input.setAttribute("aria-label", t.title)
select.setAttribute("aria-label", t.group)
select.replaceChildren(new Option(t.all, ""), ...t.groups.map((group) => new Option(group)))
prev.textContent = t.prev
next.textContent = t.next
pageInput.setAttribute("aria-label", t.page)
prev.addEventListener("click", () => run(page - 1))
next.addEventListener("click", () => run(page + 1))
pages.addEventListener("submit", (event) => {
  event.preventDefault()
  run(pageInput.valueAsNumber)
})
form.addEventListener("input", () => {
  takeReads()
  titles.replaceChildren()
  matches = []
  loadNext = undefined
  run(1)
})
form.addEventListener("submit", (event) => event.preventDefault())
run(1)
