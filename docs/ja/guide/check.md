---
description: check.expect で期待する検索結果を確認し、前回のインデックスと答えや読取量を比較する。
sidebar:
  order: 8
---

# 検索結果を確認する

`sdb build` は、新しいインデックスを作ったあと、切り替える前に設定の `check` を実行します。`check` が失敗すると、ビルドを止めて前のインデックスを残します。まず `expect` を書きます。実際に使われるクエリの一覧があり、変わった答えをすべて見つけたいときは、前回のインデックスとの比較も追加します。両方を一緒に書くこともできます。

- `expect`: 決まった検索と、期待する結果を書く
- `inputs`・`reference`・`answer`: クエリの一覧を前回のインデックスと今回のインデックスの両方で実行し、答えと読取量を比較する

## 期待する結果を書く

`check.expect` に、検索を実行して結果を確認する関数を書きます。

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import type { Database, Rows } from "./src/sdb.generated.ts"

export default defineConfig<Rows>({
  source, indexes,
  check: {
    async expect(db: Database) {
      const hits = await db.items.search("スピーカー")
      assert.equal(hits[0].id, 1)
      assert.equal((await db.items.byId(2))[0].title, "防水ケース")
    },
  },
})
```

- 関数が例外を投げるか、`false` を返すか、返した Promise が拒否されると、ビルドを止めます。検索は必ず `await` してください。
- `db` はアプリのクライアントと同じように使えます。`pagefind()` の検索も Node.js で実行するので、ブラウザは必要ありません。
- 生成した `Database` 型を使うと、検索の引数と返す列を型検査できます。型検査は `tsc` で別に実行します。生成した型は最初の `sdb build` のあとにできます。
- 検査用の検索語や `assert` は、アプリ用の生成コードに入りません。
- 確認するのは、関数に書いた条件だけです。ブラウザでファイルを配信できるか、読み込めるかは確認しません。

`sdb check` を実行すると、いまローカルにあるインデックスで同じ関数を実行します。元データの読み込みとインデックスの作成はしません。`check` を書いていない場合、`sdb check` は失敗します。

## 設定の全文の例

id、title、body、kind が文字列の記事の CSV を使う例です。期待する ID と検索語は、自分の記事に合わせてください。

```ts
import assert from "node:assert/strict";
import { defineConfig } from "static-db-builder/config";
import { csv } from "static-db-builder/source/csv";
import { exact } from "static-db-builder/engine/parquet";
import { pagefind } from "static-db-builder/engine/pagefind";
import type { Database, Rows } from "./src/sdb.generated.ts";

export default defineConfig<Rows>({
  source: csv("./articles.csv"),
  indexes: {
    articles: {
      byId: exact("id"),
      search: pagefind({
        fields: ["title", "body"],
        select: ["id", "title"],
        filterBy: ["kind"],
        language: "ja",
      }),
    },
  },
  check: {
    async expect(db: Database) {
      const hits = await db.articles.search("静的データベース", { limit: 1 });
      assert.deepEqual(hits.map(hit => hit.row.id), ["/blog/introducing-udus-dev"]);
      const [article] = await db.articles.byId(hits[0].row.id);
      assert.equal(article.title, hits[0].row.title);
    },
  },
});
```

検索の設定の候補を比較して選ぶ方法は、[検索の設定を比較して選ぶ](benchmark.md)にあります。

## 前回のインデックスと比較する

`check` に `reference`、`inputs`、`answer` を書くと、`inputs` のクエリを前回のインデックスと今回のインデックスの両方で実行し、答えと読取量を比較します。

```ts
import { httpPublished } from "static-db-builder/config"
import { local } from "static-db-builder/host/local"

const check = {
  reference: httpPublished(
    new URL("https://example.org/"),
    process.env.SDB_PUBLISHED_TOKEN ?? "",
    // 公開中のインデックスは https://example.org/sdb/manifest.json にある
    { host: local(), path: "sdb", manifest: "manifest.json", pin: { bundled: true } },
  ),
  inputs: ["checks/names.jsonl", "checks/branches.jsonl"],
  prepare: async (db) => ({ cities: await db.cities.all() }),
  answer: (db, q, { cities }) => resolve(db, cities, q),
}
```

| 項目 | 内容 |
|---|---|
| `inputs` | クエリを 1 行に 1 つ書いた JSON Lines のファイル。たとえば各行に `"地図"` のような JSON の文字列を置く |
| `answer(db, q, prepared)` | クエリ `q` から答えを返す関数。SDB が前回のインデックスと今回のインデックスのそれぞれでクライアントを作って渡す |
| `prepare(db)` | 省略できる。インデックスごとに 1 回だけ呼ばれ、返した値が `answer` の 3 つ目の引数になる。市区町村の一覧のように、どのクエリでも使う値を読んでおくときに使う |
| `reference` | 前回のインデックスの読み方。下で説明する。最初のビルドでは `null` にする |
| `maxGrowth` | 省略できる。取得の回数と読取量の増加を許す割合。既定は `0.05`（5%）。Parquet のエンジンだけを使い、ファイルの分け方も SDB に任せている場合は使われず、どちらの増加も許さない |

`reference` には、次のどれかを指定します。

- `httpPublished()`: 公開中のインデックスを HTTPS で読む
- `manifest.json` があるフォルダのパス: 元データのバージョンが、今回のインデックスと同じである必要がある。同じデータで分け方を比較するときに使う
- manifest と、ファイルを読む関数を返す関数: 型は `static-db-builder/build` の `Published`
- `null`: 今回のインデックスでクエリを実行するだけで、前回との比較はしない

比較のしかたは次のとおりです。

- SDB は、クエリごとに読んだバイト数、取得の回数、往復の回数を数えます。各ファイルの先頭のクエリは、全体とは別に読取量と回数も確認します。
- クライアントはクエリごとに作り直すので、キャッシュはクエリをまたぎません。`prepare` の読み取りは数えません。
- `prepare` の結果は、モジュールの変数に覚えずに返り値で渡してください。前回と今回のインデックスが同じ値を使うと、2 つの違いを比較できません。
- 複数のテーブルを組み合わせる `queries` を `answer` で使うときは、ビルドの設定にも `queries` を書きます。
- `check` を省略した場合と `false` の場合は、前回のインデックスを読みません。

`httpPublished()` は、公開中のインデックスの manifest を HTTPS で 1 回読み、必要なファイルだけを同じ ETag で取得します。URL は `https:` で始まり `/` で終わるものを渡し、トークンは空にできません。配信する側では、次のように応答します。

- Bearer 認証をかける
- 同じリリースのすべてのファイルに、同じ強い ETag を付ける
- `If-Match` の ETag が違えば 412 を返す
- 存在しないファイルには、同じ ETag を付けて 204 を返す
- `Range` ヘッダーが付いたリクエストには 206 を返す

取得に失敗すると、ビルドを止めます。

## 両方を書く

`expect` と比較を同じ `check` に書くと、比較が通ったあとに、別のクライアントで `expect` を実行します。`expect` の読み取りは読取量に数えません。

```ts
check: {
  inputs: ["queries.jsonl"],
  reference: null, // 最初のビルド。次からは前回のインデックスを指定する
  async answer(db: Database, q: unknown) {
    assert.ok(typeof q === "string")
    return db.articles.search(q, { limit: 3 })
  },
  async expect(db: Database) {
    assert.equal((await db.articles.byId("/maps")).length, 1)
  },
}
```
