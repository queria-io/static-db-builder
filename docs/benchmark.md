# 記事検索をブラウザで比べる

`sdb benchmark` は同じ入力を各候補でビルドし、各検索で実際に `db.articles.search(q, { limit, where })` を呼ぶ。指定した出力先や公開済みの索引には触れない。ビルド先は一時ディレクトリで、入力の版が途中で変われば比較を止める。

## 試す

Node.js、DuckDB、esbuild、playwright-core、Pagefind と Chromium が必要。下のファイルを同じディレクトリに置く。

```csv
id,title,kind
a1,river river river river river river,a
a2,river river river river river stone,a
a3,river river river river stone stone,a
b1,river river river stone stone stone,b
b2,river river stone stone stone stone,b
b3,river stone stone stone stone stone,b
```

```ts
// articles.ts
import { table, text } from "static-db-builder"

export const articles = table({ id: text(), title: text(), kind: text() })
export const options = {
  fields: [articles.title],
  filterBy: [articles.kind],
  select: [articles.id, articles.kind],
  language: "en",
}
```

```ts
// direct.ts
import { json } from "static-db-builder/json"
import { articles, options } from "./articles.ts"
export default json(articles, options)
```

```ts
// words.ts
import { pagefind } from "static-db-builder/pagefind"
import { articles, options } from "./articles.ts"
export default pagefind(articles, options)
```

```ts
// grouped.ts
import { pagefind } from "static-db-builder/pagefind"
import { articles, options } from "./articles.ts"
export default pagefind(articles, { ...options, projection: "grouped" })
```

```ts
// sdb.config.ts
import { csv } from "static-db-builder/build"
import direct from "./direct.ts"

export default {
  source: csv("./articles.csv"),
  destination: {
    host: "workers-assets", pin: { bundled: true },
    path: "data", manifest: "index.json",
  },
  indexes: { articles: direct },
  outDir: "dist/db",
}

export const benchmark = {
  index: "articles",
  id: "id",
  candidates: { json: "./direct.ts", pagefind: "./words.ts", grouped: "./grouped.ts" },
  delayMs: 10,
  inputs: [
    ...[1, 2, 3].flatMap(limit => [
      { q: "river", limit, expected: ["a1", "a2", "a3"].slice(0, limit) },
      { q: "river", limit, where: { kind: "b" }, expected: ["b1", "b2", "b3"].slice(0, limit) },
    ]),
    { q: "ive", limit: 2 },
  ],
}
```

CSV のファイル名は `articles.csv`。候補ごとに、ブラウザで使う宣言だけを default export する。パスはコマンドを実行した場所からの相対パス。通常のビルド用の indexes の代わりに、候補を 1 つずつ同じ名前で登録する。

```sh
CHROME=/path/to/chromium npx sdb benchmark
```

## 返却列の配置を比べる

通常の宣言は words.ts の形でよい。ビルドの報告では `assetLayouts.articles`、比較では各候補の `layout` に選んだ配置が出る。

- `bytes` は返却列を1つの JSON 配列にしたときの UTF-8 バイト数。`limit` は配布先の maxReadBytes（既定 64 KiB）と maxFile の小さい方。`files` は返却列だけのファイル数。
- `mode: "single"` は bytes が limit 以下の場合。初期化または初回検索と並行して全行の返却列を読む。
- `mode: "grouped"` は番号順に上限までまとめる。`starts` は各ファイルの先頭の行番号で、0から始まる。1行で読取目標を超える場合だけその行を単独で置く。ファイル上限を超える行はビルドエラーになる。
- 比較用の `projection: "grouped"` は1ファイルに収まる入力も行数でほぼ半分ずつに分ける（1行だけなら分けない）。すでに複数ファイルになる場合は自動と同じ。配布先の上限を無視する指定はない。

## 絞り込みと件数制限の順番を確かめる

上の例では、同じ語を limit 1・2・3 のそれぞれで、絞り込みなしと区分 b 指定の両方で検索する。JSON は入力順、Pagefind は語の出現頻度に差をつけて、絞り込みなしの上位3件がすべて区分 a になるようにした。各上限で実際の ID 集合も検査するため、順位が変わって試験の前提が崩れた場合も分かる。

上位を先に切ってから区分 b に絞ると、どの上限でも空になる。正しく絞ると b1、b1 と b2、b1 から b3 が順に得られる。件数の上限と区分だけを検査すると空でも通るため、ここでは expected を必ず与える。ブラウザ試験は JSON と Pagefind の2配置で各3件が合格することと、誤った空の集合を期待値に指定すると各3件とも不合格になることを確認する。

## 出力を読む

標準出力の最終行が JSON。実際の検索語と結果の ID が含まれるので、共有できる入力を使う。

- 各候補の `passed` は空でない一意の文字列 ID、limit、where、指定した場合の expected（順不同の ID 集合）の検査結果。id と where の列は select に含める。expected を省略すると取りこぼしや未知 ID は判定しない。契約違反時は終了コード 1。
- `differences` は返った ID の集合または順番が異なる検索と各候補の ID 列。違いだけでは失敗しない。
- `bytes` と `reads` は初回検索に必要な HTTP 本文と回数。入口のコード、目録、別途ロードする JS・WASM、検索結果の読み込みを含む。配信時の追加圧縮はしない。各検索で新しいフレームと URL を使う。候補を動かす順番は毎回交替する。
- `ms` は Chromium で入口の import を始めてから検索結果を得るまで。ローカル HTTP は応答ごとに delayMs ミリ秒（既定 0）待つ。`estimatedStages` は要求開始時に応答済みの最大段数に 1 を足した推定値で、因果関係を確定した段数ではない。`samples` は入力と同順。
- `readerGzip` は esbuild で束ねたブラウザ用の入口を minify して gzip -9 したバイト数。`loadedCodeGzip` は取得した JS・WASM（圧縮済み wasm.* も含む）をファイルごとに一度ずつ数えた値。後から実行コードを取る候補は後者も比べる。
- `files` と `indexBytes` は目録とエンジン付属の配布物を含む出力全体。`buildMs` はビルド呼び出しの実時間。

初版は記事検索の初回実行を比べる。通常の設定の check は実行せず、上の比較専用の検査を使う。先読み、再検索、順位の評価、最適なエンジンの自動選択は行わない。リポジトリ内ではビルド後に `CHROME=/path/to/chromium node test/benchmark-browser.mjs` で3候補の成功と期待集合の誤りによる失敗を確かめられる。
