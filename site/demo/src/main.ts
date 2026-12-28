import { artworks, takeReads, works } from "./search.ts"

const demos = {
  en: {
    data: artworks,
    example: "starry night",
    title: "Title",
    group: "Department",
    all: "All departments",
    groups: [
      "Architecture & Design",
      "Drawings & Prints",
      "Film",
      "Fluxus Collection",
      "Media and Performance",
      "Painting & Sculpture",
      "Photography",
    ],
    status: (count: string, files: number, size: string) =>
      `Artworks: ${count}. Files read: ${files} (${size}).`,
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
    status: (count: string, files: number, size: string) =>
      `作品: ${count} 件。読んだファイル: ${files} 個（${size}）。`,
    failed: "検索できませんでした。ページを読み込み直して、もう一度試してください。",
    source: "データ: 青空文庫の作品一覧（CC BY 4.0）を加工",
    sourceUrl: "https://www.aozora.gr.jp/",
  },
}

const lang = new URLSearchParams(location.search).get("lang") === "ja" ? "ja" : "en"
const t = demos[lang]

const form = document.querySelector("form")!
const input = form.querySelector("input")!
const select = form.querySelector("select")!
const titles = document.querySelector("datalist")!
const status = document.querySelector("#status")!
const list = document.querySelector("ul")!

const size = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

const item = ({ title, details }: { title: string; details: string[] }) => {
  const li = document.createElement("li")
  const strong = document.createElement("strong")
  strong.textContent = title
  li.append(strong, details.filter(Boolean).join(lang === "ja" ? " / " : ", "))
  return li
}

let latest = 0

const show = async () => {
  const current = ++latest
  const value = input.value.trim()
  const [items, options] =
    value.length < 2 ? [[], []] : await Promise.all([t.data.find(value, select.value), t.data.suggest(value)])
  if (current !== latest) return
  titles.replaceChildren(...options.slice(0, 8).map(({ title }) => new Option(title)))
  list.replaceChildren(...items.slice(0, 20).map(item))
  const { files, bytes } = takeReads()
  status.textContent = value.length < 2 ? "" : t.status(items.length.toLocaleString(lang), files, size(bytes))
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
form.addEventListener("input", run)
form.addEventListener("submit", (event) => event.preventDefault())
input.value = t.example
run()
