---
description: 同じデータとクエリで複数の検索設定を比較し、期待した結果を返したクエリ数や読み取りデータ量を計測する方法。
sidebar:
  order: 13
---

# ベンチマーク

「本文まで検索対象にするか」「別の検索エンジンへ切り替えるか」といった設定の判断には `sdb benchmark` を使用します。現在の設定と候補の設定を同じデータ・同じクエリで実行し、期待した結果を返したクエリ数や読み取りデータ量を比較できます。

`sdb benchmark` を実行しても `sdb.config.ts`、`sdb.generated.ts`、公開用インデックスは変更されません。

## ベンチマークの作成

`benchmarks/<名前>.bench.ts` にベンチマークを定義します。次の例では、題名と本文を検索する現在の設定と、題名のみを検索する設定を比較します。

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
| `search` | クエリを 1 件受け取って検索し、`expected` と比較する値の配列（ID など）を返す関数 |
| `cases` | テストするクエリ一覧。`expected` に期待する値を指定する（`[]` は一致なしを期待）。`expected` を省略したクエリは正誤判定を行わずに読み取り量のみ計測する |
| `candidates` | 試したい候補設定。名前を付け、`sdb.config.ts` から変更する検索のみ記述する |
| `match` | 正解とみなす判定条件。既定値は `"contains"` |
| `pick` | 採用候補を選ぶ評価基準。省略すると比較結果の表示のみ行う |

`match` に指定できる値は次のとおりです。

| `match` | 正解となる条件 |
|---|---|
| `"contains"` | `expected` の値がすべて結果に含まれる（他の値が含まれても可） |
| `"set"` | `expected` の値のみが結果に含まれる（順序は不問） |
| `"order"` | `expected` の値のみが同じ順序で結果に含まれる |

- 異なる検索エンジンを比較する場合は、`search` 関数の戻り値の形を揃えてください。`pagefind()` は `{ row }` の配列を、`exact()`・`prefix()`・`contains()` は行の配列を返します。
- クエリ数が多い場合は JSON ファイルにまとめ、`readFileSync` で読み込んで `cases` に渡します。
- 過去の設定を `candidates` に残しておくと、データ量が増えたあとも同じ基準で再評価できます。

## 実行する

```sh
npx sdb benchmark                  # benchmarks/ 配下をすべて実行
npx sdb benchmark articles         # 指定したベンチマークのみ実行
npx sdb benchmark articles --open  # 比較レポートをブラウザで開く
npx sdb benchmark articles --save  # 結果を Git 管理用ファイルに保存
```

## 評価基準の設定

`pick` に評価基準を指定すると、条件を満たす最適な候補に `*` が付きます。

- `minimize` または `maximize` に、最小化または最大化したい指標を 1 つ指定します。
- `require` に満たすべき制約条件を指定します。`"current"` は現在の設定の値を表し、`correct` のように大きいほど良い指標では「以上」、`bytes` のように小さいほど良い指標では「以下」が条件になります。

例の `require: { regressions: 0 }, minimize: "bytes"` は、「現在の設定より悪化するクエリをゼロに保ちつつ、読み取りデータ量を最小にする設定」を選びます。`correct` の総数だけを条件にすると「別クエリが改善する代わりに既存クエリが壊れる設定」も通ってしまうため、`regressions: 0` の指定が有効です。

| 指標 | 内容 |
|---|---|
| `correct` | 期待した結果を返したクエリ数 |
| `first` | 先頭の結果が `expected` に含まれていたクエリ数 |
| `regressions` | 現在の設定では正解し、候補設定では不正解になったクエリ数 |
| `failed` | エラーが発生したクエリ数 |
| `bytes` | 初回検索時の平均読み取りデータ量（利用する WASM モジュールを含む） |
| `maxBytes` | 初回検索時の最大読み取りデータ量 |
| `nextBytes` | 同一クライアントで続けて検索したときの平均読み取りデータ量 |
| `reads` | 初回検索時の平均読み取り回数 |
| `trips` | 初回検索時の平均ラウンドトリップ数 |
| `files`、`size` | インデックスのファイル数と合計サイズ |

- エラー数（`failed`）が現在の設定より増える候補は既定で除外されます。許容する場合は `require: { failed: 3 }` のように明示してください。
- 制約条件を満たさない候補には、違反した条件と実測値が表示されます。
- **計測対象の範囲**: 読み取りデータ量はネットワーク圧縮前のサイズであり、`manifest.json` は含みません。また、検索の実行時間やアプリの JavaScript バンドルサイズは計測対象外です。

## 選んだ設定を適用する

現在の設定より基準に合う候補が見つかると、`sdb.config.ts` の変更箇所が表示されます。設定ファイルが自動で書き換わることはありません。

```text
* title-only has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.articles.search
- pagefind({ fields: ["title", "body"], select: ["id"], language: "ja" })
+ pagefind({ fields: ["title"], select: ["id"], language: "ja" })
```

`+` の行に合わせて `sdb.config.ts` を編集し、`npx sdb build` を実行してください。検索の種類を変更した場合は戻り値の型が変わる可能性があるため、アプリの型チェックも実行してください。なお、`sdb benchmark` は `sdb.config.ts` の `check` を実行しません。

## 結果ファイル

| ファイル | 内容 | Git 管理 |
|---|---|---|
| `benchmarks/<名前>.result.json` | 候補ごとの指標と採用候補（`--save` 指定時に出力） | コミットする |
| `.sdb/benchmarks/<名前>.html` | クエリごとの結果を並べて確認できる比較レポート | コミットしない |

`result.json` をコミットしておくと、次回実行時に前回からの数値・結果の差分や、元データ・クエリ・`match`・SDB バージョンの変化が表示されます。

HTML レポートにはクエリと検索結果がそのまま含まれます。機密情報を含むクエリを使った場合は、共有範囲に注意してください。
