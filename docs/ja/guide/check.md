---
description: check.expect で期待する検索結果を確認し、前回のインデックスと答えや読取量を比較する。
sidebar:
  order: 8
---

# 検索結果を確認する

`sdb build` は、新しいインデックスを作ったあと、切り替える前に設定の `check` を実行します。`check` が失敗すると、ビルドを止めて前のインデックスを残します。まず `expect` を書きます。実際に使われるクエリの一覧があり、変わった答えをすべて見つけたいときは、前回のインデックスとの比較も追加します。両方を一緒に書くこともできます。

- `expect`: 決まった検索と、期待する結果を書く
- `inputs`・`answer`: クエリの一覧を前回のインデックスと今回のインデックスの両方で実行し、答えと読取量を比較する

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

## 使用中のバージョンと比較する

インデックスを[クラウドのストレージやサーバーのフォルダ](deploy.md)に置く場合は、`reference` を書かずに `inputs` と `answer` を書きます。`sdb deploy` は、アップロードの前に、`inputs` のクエリを使用中のバージョンと新しいインデックスの両方で実行し、答えと読取量を比較します。

```ts
check: {
  inputs: ["checks/names.jsonl"],
  answer: (db: Database, name: string) => db.items.byName(name),
  maxChanged: 0.1, // 省略できる。答えが変わってよいのは 10% まで
},
```

```text
compared with 327de512-dd37 (in use), 120 queries
  answers     6 changed
  reads       2,202 -> 2,202
  bytes       60,734,118 -> 60,741,902
  round trips 372 -> 372
```

データを更新すると一部の答えは変わるので、答えが変わっただけではデプロイを止めません。次の場合は、新しいバージョンをアップロードしますが、切り替えずにエラーで終わります。

- 答えが変わった割合が `maxChanged` を超えた。`maxChanged` を書かなければ、いくつ変わってもよい
- 元データのバージョンが同じなのに、答えが変わった
- 取得の回数か読取量の合計が、`maxGrowth`（既定は 5%）を超えて増えた
- 答えが同じクエリで、往復の回数が増えた

このとき、使用中のバージョンは変わりません。新しいバージョンの ID を付けて `sdb versions compare <id>` を実行すると、変わった答えごとに、前と後の内容を表示します。変化に問題がなければ、`sdb versions deploy <id>` で切り替えます。ビルドをやり直す必要はありません。

- 新しいインデックスでエラーになるクエリがあると、アップロードの前にビルドを止めます。
- `sdb versions upload` も同じ比較を表示し、切り替えは行いません。`sdb build` と `sdb check` は、新しいインデックスでクエリを実行するだけです。
- 最初のデプロイと、検索や列を変えたあとのデプロイでは比較しません。今の設定では前のインデックスを読めないためです。このときの確認には `expect` を使います。同じデータで設定を比較するときは、[`sdb benchmark`](benchmark.md) を使います。
- 時間は通信環境やマシンによって変わるので、回数とバイト数を比較します。同じインデックスなら、毎回同じ数になります。
- `sdb deploy` の出力には、クエリと答えは入りません。`sdb versions compare` は両方を表示するので、公開したくない内容を含むときは、ほかの人がログを読める場所で実行しないでください。

## 指定したインデックスと比較する

インデックスをアプリと一緒にデプロイする場合や、使用中のバージョン以外と比較する場合は、`reference` を書きます。このときは、答えが 1 つでも変わるとビルドを止めます。`check` に `reference`、`inputs`、`answer` を書くと、`inputs` のクエリを前回のインデックスと今回のインデックスの両方で実行し、答えと読取量を比較します。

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
| `reference` | 前回のインデックスの読み方。下で説明する。最初のビルドでは `null` にする。省略すると、[使用中のバージョンと比較する](#使用中のバージョンと比較する) |
| `maxChanged` | 省略できる。使用中のバージョンと答えが違ってよい割合。`0` から `1` で書く。`reference` とは一緒に使えない |
| `maxGrowth` | 省略できる。取得の回数と読取量の増加を許す割合。既定は `0.05`（5%）。`reference` を指定し、Parquet のエンジンだけを使い、ファイルの分け方も SDB に任せている場合は使われず、どちらの増加も許さない |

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

`expect` と比較を同じ `check` に書くと、`expect` は別のクライアントで実行します。`reference` を指定した場合は比較が通ったあとに、使用中のバージョンと比較する場合は比較の前に実行します。`expect` の読み取りは読取量に数えません。

```ts
check: {
  inputs: ["queries.jsonl"],
  async answer(db: Database, q: unknown) {
    assert.ok(typeof q === "string")
    return db.articles.search(q, { limit: 3 })
  },
  async expect(db: Database) {
    assert.equal((await db.articles.byId("/maps")).length, 1)
  },
}
```
