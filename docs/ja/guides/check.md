---
description: ビルドごとに検索結果を検証し、意図しない変化があった場合に公開前でビルドを失敗させる方法。
sidebar:
  order: 11
---

# 検索結果のテスト

設定や元データを変更すると、検索に一致する行や並び順が変わることがあります。`sdb.config.ts` の `check` にテストを設定しておくと、ビルドごとに検索結果を検証できます。テストが失敗するとビルドエラーとなり、前のインデックスがそのまま残ります。

テストには 2 種類あります。まずは `expect` から始めるのがおすすめです。

- `expect`: 特定のクエリに対して期待する検索結果を記述する
- `compare`: 多数のクエリを前のインデックスと新しいインデックスの両方で実行し、結果の変化や読み取り量の増加を検出する

## 期待する結果を書く

`check.expect` に、検索を実行して結果を検証する非同期関数を設定します。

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

関数が例外を投げるか `false` を返すとビルドが失敗します。すべての検索呼び出しに `await` を付けてください。

- `db` はアプリで使うクライアントと同じインターフェースです。
- `Database` 型は初回の `sdb build` で生成されます。型の不整合は `tsc` で型チェックできます。
- 検証対象は検索結果のみです。ブラウザからの HTTP アクセスや CORS 設定は確認しません。

`sdb check` を実行すると、インデックスを再ビルドせずに手元のインデックスで同じテストを実行できます。

## 使用中のバージョンと比較する

インデックスを[クラウドストレージやバージョン管理されたサーバーのフォルダ](deploy.md)に配置している場合は、公開中のバージョンと比較できます。`check.compare` にクエリ一覧ファイルと、クエリから結果を返す `answer` 関数を設定します。

```ts
check: {
  compare: {
    inputs: ["checks/names.jsonl"],
    answer: (db: Database, name: string) => db.items.byName(name),
    maxChanged: 0.1, // 省略可。結果が変わってよい割合の上限（10%）
  },
},
```

クエリファイルには 1 行につき 1 件、`"地図"` のような JSON 値を記述します。

`sdb deploy` は公開前に使用中のバージョンと新しいインデックスの両方で全クエリを実行し、差分を表示します。

```text
compared with 327de512-dd37 (in use), 120 queries
  answers     6 changed
  reads       2,202 -> 2,202
  bytes       60,734,118 -> 60,741,902
  round trips 372 -> 372
```

この例では 120 件中 6 件の結果が変化しています。`reads` は読み取り回数、`bytes` は読み取りデータ量、`round trips` はネットワークのラウンドトリップ数です。

通常のデータ更新では結果の一部が変わるのが自然なため、結果の変化だけではデプロイは止まりません。ただし次のいずれかに該当する場合、`sdb deploy` は新しいバージョンをアップロードするだけで公開中のバージョンは切り替えず、エラー終了します。

- 結果が変わった割合が `maxChanged` を超えた（未指定の場合は件数制限なし）
- 元データのバージョンが同じにもかかわらず結果が変わった
- 読み取り回数または読み取りデータ量の合計が 5% を超えて増加した（`maxGrowth` で変更可能）
- 同じ結果を返すクエリでネットワークのラウンドトリップ数が増えた

切り替えが行われなかった場合は、新しいバージョンの ID を指定して `sdb versions compare <id>` を実行し、変更前後の結果を確認してください。問題がなければ `sdb versions deploy <id>` で切り替えます。

- 新しいインデックスで例外が発生するクエリがある場合、アップロード前にデプロイが失敗します。
- 初回デプロイ時や検索・列の変更直後は、新しい設定で以前のインデックスを読めないため比較はスキップされます。こうしたデプロイには `expect` を併用してください。
- `sdb versions compare` はクエリと結果をそのまま出力します。機密情報を含む場合は、第三者がログを閲覧できる環境で実行しないでください（`sdb deploy` は件数のみ出力します）。
- `sdb versions upload` でも同じ比較結果が表示されます。`sdb build` と `sdb check` は新しいインデックスでクエリを実行し、エラーが起きないことのみ確認します。

同じデータ上で複数の検索設定を比較する場合は [`sdb benchmark`](benchmark.md) を使用してください。

## 指定したインデックスと比較する

インデックスをアプリと一緒にデプロイしている場合は、`reference` に比較対象のインデックスを指定します。`reference` を指定した場合、結果が 1 件でも変わるとビルドが失敗します。

```ts
import { httpPublished } from "static-db-builder/config"
import { local } from "static-db-builder/host/local"

const check = {
  compare: {
    reference: httpPublished(
      new URL("https://example.org/"),
      process.env.SDB_PUBLISHED_TOKEN ?? "",
      // https://example.org/sdb/manifest.json の公開インデックスを参照。
      // pin: { bundled: true } はサイトと一緒に公開した構成に合わせる設定
      { host: local(), path: "sdb", manifest: "manifest.json", pin: { bundled: true } },
    ),
    inputs: ["checks/names.jsonl", "checks/branches.jsonl"],
    prepare: async (db) => ({ cities: await db.cities.all() }),
    answer: (db, q, { cities }) => resolve(db, cities, q),
  },
}
```

`reference` には次のいずれかを指定します。

| `reference` | 比較対象 |
|---|---|
| `httpPublished()` | HTTPS 経由で取得する公開中のインデックス |
| `manifest.json` を含むフォルダのパス | ローカルのインデックス（元データのバージョンが一致している必要あり） |
| 関数 | マニフェストとファイル読み取り関数を返す関数（型は `static-db-builder/build` の `Published`） |
| `false` | 比較せずクエリがエラーにならないことのみ検証（初回ビルド向け） |

`compare` のその他のオプションは次のとおりです。

| オプション | 内容 |
|---|---|
| `inputs` | クエリを 1 行に 1 件記述した JSON Lines ファイル |
| `answer(db, q, prepared)` | クエリ `q` の結果を返す関数。新旧それぞれのインデックスで 1 回ずつ呼ばれる |
| `prepare(db)` | 省略可。市区町村一覧のように全クエリで共通して使うデータを読み込み、`answer` の第 3 引数として渡す |
| `maxChanged` | 省略可。結果の変化を許容する割合（`0`〜`1`）。`reference` とは併用不可 |
| `maxGrowth` | 省略可。読み取り回数・読み取りデータ量の増加を許容する割合。既定値は `0.05`（5%） |

- `prepare` で読み込んだ値は外部変数に保存せず、必ず戻り値として返してください。外部変数に保存すると新旧インデックスで同じ値を参照してしまい、差分を検出できなくなります。
- `answer` 内で複数テーブルにまたがる検索を呼ぶ場合は、`sdb.config.ts` の `queries` にもその検索を定義してください。
- クエリごとに新しいクライアントが生成されるためキャッシュは持ち越されません。また `prepare` 内の読み取りは比較指標に含まれません。
- `reference` を指定しており、かつ既定パーティションの `engine/parquet` 検索のみで構成されている場合、`maxGrowth` は適用されず、読み取り回数やデータ量が少しでも増加するとビルドが失敗します。

### `httpPublished()` を使うサーバーの要件

`httpPublished()` には `https:` で始まり `/` で終わる URL と、空でない Bearer トークンを指定します。`sdb deploy` で運用するクラウドストレージは自動で要件を満たしますが、独自の HTTP サーバーで配信する場合は、Bearer 認証の必須化、リリース単位で共通の強い `ETag` の付与（`If-Match` 不一致時は `412`）、存在しないファイルに対する同じ `ETag` 付きの `204` 応答、および `Range` リクエストへの `206` 応答が必要です。読み取れないファイルがあるとビルドは失敗します。
