# 検索の設定を比べて選ぶ

`sdb benchmark` は、`sdb.config.ts` の現在の設定と、試したい設定の候補を、同じデータと同じ質問で比べます。Node.js で検索するので、ブラウザの用意は要りません。公開用の出力と `sdb.generated.ts` は変更しません。

## 書き方

`benchmarks/<名前>.bench.ts` に書きます。元データと現在の設定は `sdb.config.ts` から読むので、候補には変える検索だけを書きます。

```ts
// benchmarks/articles.bench.ts
import { defineBenchmark } from "static-db-builder/config"
import { fullText } from "static-db-builder/engine/parquet"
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
    substring: { articles: { search: fullText("title") } },
  },
  pick: { require: { regressions: 0 }, minimize: "bytes" },
})
```

| 設定 | 内容 |
|---|---|
| `search` | 質問 1 件を検索し、結果を見分ける値の配列を順番どおりに返す関数。引数は `db` と `cases` の `query` |
| `cases` | 質問の一覧。`query` の形は自由。`expected` には返ってほしい値を書く。`[]` は「何も返らない」を表す。省略した質問は正解数に含めない |
| `match` | 正解とする条件。下の表から選ぶ。省略すると `"contains"` |
| `candidates` | 候補の名前と、`sdb.config.ts` から変える検索。書かなかった検索は現在の設定を使う。`sdb.config.ts` にない表や検索の名前はエラーになる |
| `pick` | 候補を選ぶ基準。省略すると比較だけを行う |

| `match` | 正解とする条件 |
|---|---|
| `"contains"` | `expected` の値がすべて返る。ほかの値が返ってもよい |
| `"set"` | `expected` の値だけが返る。順番は問わない |
| `"order"` | `expected` の値だけが、同じ順番で返る |

- 検索の種類によって返り値の形が違うときは、`search` の中でそろえます。`pagefind()` と `fullText()` は `{ row }` の配列、`exact()` と `prefix()` は行の配列を返します。
- BIGINT の列の値は、`expected` に数値で書けます。JavaScript の数値で正確に表せない大きさの値は、文字列で書きます。
- 質問が多いときは JSON ファイルに置き、`readFileSync` で読んで `cases` に渡します。
- 過去の設定を候補に残しておくと、実行するたびに現在のデータで測り直します。

## 実行する

```sh
npx sdb benchmark                  # benchmarks/ のすべて
npx sdb benchmark articles         # 1 つだけ
npx sdb benchmark articles --open  # 比較の画面をブラウザで開く
npx sdb benchmark articles --save  # 結果を Git に残すファイルに書く
```

## 選ぶ基準

`pick` には、`minimize`（小さいほどよい）か `maximize`（大きいほどよい）のどちらかに指標を 1 つ書きます。`require` には守る条件を書きます。`"current"` は現在の設定の値、数値はその値です。正解数のように大きいほどよい指標では「以上」、読取量のように小さいほどよい指標では「以下」が条件になります。

- 正解数だけを条件にすると、ある質問が良くなり別の質問が悪くなった候補も選ばれます。悪くなる質問を許さないときは `require: { regressions: 0 }` と書きます。
- 条件を満たさない候補には、満たさなかった条件と値を表示します。
- エラーになる質問が現在の設定より多い候補は選びません。許す件数は `require: { failed: 3 }` のように指定できます。
- 同じ値の候補が複数あるときは、現在の設定を優先します。

| 指標 | 内容 |
|---|---|
| `correct` | `match` の条件を満たした質問の数 |
| `first` | 先頭の結果が `expected` に含まれた質問の数 |
| `regressions` | 現在の設定では正解で、候補では正解にならない質問の数 |
| `failed` | エラーになった質問の数。新しいクライアントで検索したときと、別の検索に続けて検索したときの両方を調べる |
| `bytes` | クライアントを作った後、最初に検索するときの平均読取量。検索が読み込む WASM を含む |
| `maxBytes` | 最初の検索の読取量が最も多い質問の読取量 |
| `nextBytes` | 続けて次の質問を検索するときの平均読取量。読み終えたファイルは数えない |
| `reads` | 最初の検索で読むファイルと範囲の平均の数。同じものは 1 回と数える |
| `trips` | 最初の検索で、前の取得を待ってから始まる取得の段数の平均 |
| `files`、`size` | 索引全体のファイル数と容量 |

- クライアントを作るときに読む `manifest.json` は、読取量と取得回数に含めません。
- 読取量は圧縮して配信する前の大きさです。
- アプリに含まれる JavaScript の大きさと、検索にかかる時間は測りません。
- 平均には、エラーになった検索を含めません。

## 選ばれた設定を採用する

現在の設定より基準に合う候補があると、`sdb.config.ts` の直す場所と、直す前後のコードを表示します。

```text
* title-only has the lowest bytes where failed <= current and regressions <= 0. To use it, edit sdb.config.ts:

indexes.articles.search
- pagefind({ fields: ["title", "body"], select: ["id"], language: "ja" })
+ pagefind({ fields: ["title"], select: ["id"], language: "ja" })
```

直したら `sdb build` を実行し、アプリの型検査を行います。ベンチマークは `sdb.config.ts` の `check` を実行しないので、採用してよいかはビルドの検査で確かめます。検索の種類が変わると、アプリに返る値の形も変わることがあります。設定ファイルは自動では書き換えません。

## 結果のファイル

| ファイル | 内容 | Git |
|---|---|---|
| `benchmarks/<名前>.result.json` | 候補ごとの設定と指標、選ばれた候補、元データのバージョン、質問と `search` のハッシュ、検索結果のハッシュ。`--save` を付けたときに上書きする | 入れる |
| `.sdb/benchmarks/<名前>.html` | 比較の画面。質問ごとに各候補の結果を並べる | 入れない |

- `result.json` には日時や所要時間を書かないので、データと設定が同じなら同じ内容になります。これまでの変化は Git の履歴で確認できます。
- `result.json` があると、実行するたびに、保存した結果から変わった数値、設定、検索結果を表示します。元データ、質問、`match`、SDB のバージョンが変わったときは、そのことも表示します。
- HTML には質問と検索結果がそのまま入ります。公開できない質問を使ったときは、共有する相手に注意してください。
- `workload` は、質問と `search` に書いたコードのハッシュです。`search` の外にある定数や関数の変更は含みません。変更によって検索結果が変わったときは、検索結果のハッシュで分かります。
