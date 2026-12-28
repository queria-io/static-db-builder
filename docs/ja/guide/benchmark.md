---
description: 検索の設定をいくつか試し、正しく見つかる数や読む量を比較する方法。
sidebar:
  order: 10
---

# 検索の設定を比較して選ぶ

「本文も検索の対象にするか」「検索の種類を変えるか」のように設定で迷ったときは、`sdb benchmark` で比較できます。今の設定と試したい設定を、同じデータと同じクエリで実行し、正しく見つかった数や読んだ量を表示します。

`sdb.config.ts`、`sdb.generated.ts`、公開用のインデックスは変わりません。

## 比較の内容を書く

`benchmarks/<名前>.bench.ts` に書きます。次の例は、題名と本文を検索する今の設定と、題名だけを検索する設定を比較します。

```ts
// benchmarks/articles.bench.ts
import { defineBenchmark } from "static-db-builder/config"
import { pagefind } from "static-db-builder/engine/pagefind"
import type { Database, Rows } from "../src/sdb.generated.ts"

export default defineBenchmark<Rows>({
  search: async (db: Database, q: string) =>
    (await db.articles.search(q, { limit: 10 })).map((hit) => hit.row.id),
  cases: [
    { query: "地図", expected: ["/maps"] },
    { query: "存在しない語", expected: [] },
  ],
  candidates: {
    "title-only": {
      articles: { search: pagefind({ fields: ["title"], select: ["id"], language: "ja" }) },
    },
  },
  pick: { require: { regressions: 0 }, minimize: "bytes" },
})
```

| 設定 | 内容 |
|---|---|
| `search` | クエリを 1 つ受け取って検索し、ID などの配列を返す関数。配列の値を `expected` と比較する |
| `cases` | クエリの一覧。`expected` に、見つかってほしい値を書く。`[]` は「何も見つからない」。`expected` を書かないクエリは、正解かどうかを判定しない |
| `candidates` | 試す設定。名前を付けて、`sdb.config.ts` から変える検索だけを書く |
| `match` | 正解とする条件。省略すると `"contains"` |
| `pick` | 設定を選ぶ基準。省略すると、比較だけを行う |

`match` には、次のどれかを書きます。

| `match` | 正解とする条件 |
|---|---|
| `"contains"` | `expected` の値がすべて見つかる。ほかの値があってもよい |
| `"set"` | `expected` の値だけが見つかる。順番は問わない |
| `"order"` | `expected` の値だけが、同じ順番で見つかる |

- 検索の種類を変えて比較するときは、`search` がどの設定でも同じ形の値を返すように書きます。`pagefind()` は `{ row }` の配列を、`exact()`、`prefix()`、`contains()` は行の配列を返します。
- クエリが多いときは、JSON ファイルに書き、`readFileSync` で読んで `cases` に渡します。
- `expected` では、BIGINT の列の値も数値で書けます。JavaScript の数値で正確に表せない大きい値は、文字列で書きます。
- 前に使っていた設定を `candidates` に残しておくと、データが増えたあとでも比較できます。

## 実行する

```sh
npx sdb benchmark                  # benchmarks/ のすべて
npx sdb benchmark articles         # 1 つだけ
npx sdb benchmark articles --open  # 比較の画面をブラウザで開く
npx sdb benchmark articles --save  # 結果を Git に残すファイルに書く
```

## 選ぶ基準を書く

`pick` に基準を書くと、合う設定に `*` が付きます。

- `minimize` か `maximize` に、いちばん小さく、または大きくしたい指標を 1 つ書きます。
- `require` に、守る条件を書きます。`"current"` は今の設定の値です。`correct` のように大きいほどよい指標では「以上」、`bytes` のように小さいほどよい指標では「以下」が条件になります。

例の `require: { regressions: 0 }, minimize: "bytes"` は、「今より悪くなるクエリがないもののうち、読む量がいちばん少ないもの」を選びます。正解の数だけを条件にすると、あるクエリがよくなり、別のクエリが悪くなった設定も選ばれるので、`regressions` を使います。

| 指標 | 内容 |
|---|---|
| `correct` | 正解したクエリの数 |
| `first` | 先頭の結果が `expected` に入っていたクエリの数 |
| `regressions` | 今の設定では正解し、試す設定では正解しなかったクエリの数 |
| `failed` | エラーになったクエリの数 |
| `bytes` | 最初の検索で読む量の平均。検索に使う WASM も含む |
| `maxBytes` | 最初の検索で読む量の最大 |
| `nextBytes` | 続けて検索したときに読む量の平均 |
| `reads` | 最初の検索で読む回数の平均 |
| `trips` | 最初の検索で、前の読み取りが終わるのを待った回数の平均 |
| `files`、`size` | インデックスのファイルの数と、合計のサイズ |

- エラーになるクエリが今より多い設定は、選ばれません。`require: { failed: 3 }` のように書くと、その数まで許します。
- 条件を満たさない設定には、満たさなかった条件と値が表示されます。
- 値が同じときは、今の設定を優先します。
- 読む量は、通信で圧縮する前のサイズです。`manifest.json` は含めません。検索にかかる時間と、アプリの JavaScript のサイズは測りません。

## 選んだ設定を使う

今より基準に合う設定があると、`sdb.config.ts` の直す場所が表示されます。設定ファイルは自動では変わりません。

```text
* title-only has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.articles.search
- pagefind({ fields: ["title", "body"], select: ["id"], language: "ja" })
+ pagefind({ fields: ["title"], select: ["id"], language: "ja" })
```

`+` の行に書き換えて、`npx sdb build` を実行してください。検索の種類を変えたときは、アプリが受け取る値の形も変わることがあるので、型の検査も行います。`sdb benchmark` は、設定の `check` を実行しません。

## 結果のファイル

| ファイル | 内容 | Git |
|---|---|---|
| `benchmarks/<名前>.result.json` | 設定ごとの指標と、選ばれた設定。`--save` を付けたときに書く | 入れる |
| `.sdb/benchmarks/<名前>.html` | クエリごとの結果を並べて比較する画面 | 入れない |

`result.json` をコミットしておくと、次に実行したときに、前回から変わった数値や検索結果が表示されます。元のデータ、クエリ、`match`、SDB のバージョンが変わったことも分かります。日時や実行時間は入らないので、同じデータと設定なら同じ内容になります。

- HTML には、クエリと検索結果がそのまま入ります。見せたくないクエリを使ったときは、共有する相手に注意してください。
- `result.json` の `workload` は、クエリと `search` のコードが変わったかを判定するためのハッシュです。`search` の外に書いた関数や定数の変更は判定できません。その変更で検索結果が変わったときは、結果のハッシュが変わります。
