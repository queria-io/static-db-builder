---
description: ビルドのたびに検索結果をテストし、期待と違うときにビルドを止める方法。
sidebar:
  order: 8
---

# 検索結果のテスト

設定やデータを変えると、検索結果の内容や順番も変わることがあります。ビルドのたびに、検索結果が期待どおりかをテストする方法を説明します。テストは設定の `check` に書きます。テストが失敗するとビルドが止まり、前のインデックスが残ります。

テストの方法は 2 つあります。最初は `expect` だけで十分です。

- `expect`: 「この検索では、この結果が返る」という例を書く
- `compare`: たくさんのクエリを前のインデックスでも実行し、結果が変わったものを見つける

## 期待する結果を書く

`check.expect` に、検索して結果を確認する関数を書きます。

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

関数がエラーになるか `false` を返すと、ビルドが止まります。検索には、必ず `await` を付けてください。

- `db` は、アプリのクライアントと同じように使えます。
- `Database` 型は、最初の `sdb build` で作られます。型の間違いは、`tsc` を実行すると見つかります。
- ここに書いた内容は、アプリのコードには入りません。
- 確認するのは検索結果だけです。ブラウザからファイルを読めるかどうかは確認しません。

`sdb check` を実行すると、インデックスを作り直さずに、手元にあるインデックスで同じ確認ができます。

### 記事の検索での例

記事の CSV を使う例です。CSV には、文字列の id、title、body、kind の列があります。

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

## 使用中のバージョンと比較する

インデックスを[クラウドのストレージやサーバーのフォルダ](deploy.md)に置いている場合は、公開中のインデックスと比較できます。`check.compare` に、クエリのファイルと、クエリから結果を返す関数を書きます。

```ts
check: {
  compare: {
    inputs: ["checks/names.jsonl"],
    answer: (db: Database, name: string) => db.items.byName(name),
    maxChanged: 0.1, // 省略できる。答えが変わってよいのは 10% まで
  },
},
```

クエリのファイルには、1 行に 1 つ、`"地図"` のような JSON を書きます。

`sdb deploy` は、アップロードの前に、使用中のバージョンと新しいインデックスの両方で全部のクエリを実行し、違いを表示します。

```text
compared with 327de512-dd37 (in use), 120 queries
  answers     6 changed
  reads       2,202 -> 2,202
  bytes       60,734,118 -> 60,741,902
  round trips 372 -> 372
```

この例では、120 件のうち 6 件の結果が変わりました。`reads` は読んだ回数、`bytes` は読んだ量、`round trips` は通信を待った回数です。時間は環境によって変わるので、比較しません。

データを更新すれば結果も変わるので、変わっただけではデプロイは止まりません。次の場合は、アップロードだけを行い、使用中のバージョンを切り替えずにエラーで終わります。

- 結果が変わった割合が `maxChanged` を超えた。`maxChanged` を書かなければ、いくつ変わってもよい
- 元のデータのバージョンが同じなのに、結果が変わった
- 読んだ回数か量の合計が、5% を超えて増えた。割合は `maxGrowth` で変えられる
- 結果が同じクエリで、通信を待つ回数が増えた

切り替わらなかったときは、新しいバージョンの ID を付けて `sdb versions compare <id>` を実行します。変わった結果ごとに、前と後の内容が表示されます。問題がなければ、`sdb versions deploy <id>` で切り替えます。

- 新しいインデックスでエラーになるクエリがあると、アップロードの前に止まります。
- 最初のデプロイと、検索や列を変えたあとのデプロイでは、比較しません。前のインデックスを今の設定では読めないためです。このときの確認には `expect` を使います。
- `sdb versions compare` は、クエリと結果を表示します。見せたくない内容を含むときは、ほかの人がログを読める場所で実行しないでください。`sdb deploy` は件数だけを表示します。
- `sdb versions upload` も、同じ比較を表示します。`sdb build` と `sdb check` は、新しいインデックスでクエリを実行し、エラーがないことだけを確認します。

同じデータで設定を比較するときは、[`sdb benchmark`](benchmark.md) を使います。

## 指定したインデックスと比較する

インデックスをアプリと一緒に公開している場合は、比較する相手を `reference` に書きます。この場合は、結果が 1 つでも変わるとビルドが止まります。

```ts
import { httpPublished } from "static-db-builder/config"
import { local } from "static-db-builder/host/local"

const check = {
  compare: {
    reference: httpPublished(
      new URL("https://example.org/"),
      process.env.SDB_PUBLISHED_TOKEN ?? "",
      // 公開中のインデックスは https://example.org/sdb/manifest.json にある
      { host: local(), path: "sdb", manifest: "manifest.json", pin: { bundled: true } },
    ),
    inputs: ["checks/names.jsonl", "checks/branches.jsonl"],
    prepare: async (db) => ({ cities: await db.cities.all() }),
    answer: (db, q, { cities }) => resolve(db, cities, q),
  },
}
```

`reference` には、次のどれかを書きます。

| `reference` | 比較する相手 |
|---|---|
| `httpPublished()` | 公開中のインデックス。HTTPS で読む |
| `manifest.json` があるフォルダのパス | 手元のインデックス。元のデータのバージョンが同じである必要がある |
| 関数 | manifest と、ファイルを読む関数を返す。型は `static-db-builder/build` の `Published` |
| `false` | 比較しない。クエリを実行するだけ。最初のビルドで使う |

`compare` のほかの設定は次のとおりです。

| 設定 | 内容 |
|---|---|
| `inputs` | クエリを 1 行に 1 つ書いた JSON Lines のファイル |
| `answer(db, q, prepared)` | クエリ `q` の結果を返す関数。前と今のインデックスで 1 回ずつ呼ばれる |
| `prepare(db)` | 省略できる。市区町村の一覧のように、どのクエリでも使う値を読む関数。返した値が `answer` の 3 つ目の引数になる |
| `maxChanged` | 省略できる。結果が変わってよい割合。`0` から `1` で書く。`reference` とは一緒に使えない |
| `maxGrowth` | 省略できる。読む回数と量が増えてよい割合。既定は `0.05`（5%） |

- `prepare` で読んだ値は、変数に保存せずに返してください。保存すると、前と今のインデックスで同じ値を使うことになり、違いを見つけられません。
- 複数のテーブルを使う検索を `answer` で呼ぶときは、設定の `queries` にもその検索を書きます。
- クエリごとに新しいクライアントで検索します。前のクエリで読んだデータは使いません。`prepare` で読んだ量は、比較に含めません。
- `reference` を指定し、検索が `engine/parquet` だけで、ファイルの分け方を指定していない場合、`maxGrowth` は使われません。読む回数か量が少しでも増えると、ビルドが止まります。

### 公開中のインデックスを読むサーバーの条件

`httpPublished()` に渡す URL は、`https:` で始まり `/` で終わる必要があります。2 つ目の引数はトークンで、空にできません。サーバーは、次のように応答してください。

- Bearer 認証をかける
- 同じリリースのすべてのファイルに、同じ強い ETag を付ける
- `If-Match` の ETag が違えば 412 を返す
- 存在しないファイルには、同じ ETag を付けて 204 を返す
- `Range` ヘッダーが付いたリクエストには 206 を返す

読めないファイルがあると、ビルドが止まります。

## 両方を書く

`expect` と `compare` は、同じ `check` に書けます。`expect` で読んだ量は、比較に含めません。

```ts
check: {
  async expect(db: Database) {
    assert.equal((await db.articles.byId("/maps")).length, 1)
  },
  compare: {
    inputs: ["queries.jsonl"],
    async answer(db: Database, q: unknown) {
      assert.ok(typeof q === "string")
      return db.articles.search(q, { limit: 3 })
    },
  },
}
```
