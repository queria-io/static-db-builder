---
description: 設定・元データ・エンジン・デプロイ先のプラグイン開発リファレンス。
sidebar:
  order: 7
---

# プラグイン開発

SDB が標準対応していない設定プリセット、データ形式、検索エンジン、ストレージを追加するにはプラグインを作成します。

| 目的 | プラグインの種類 |
|---|---|
| 設定の既定値やプリセットを自動生成する | [設定を決めるプラグイン](#設定を決めるプラグイン) |
| 別のデータ形式を読み込む | [元データを読むプラグイン](#元データを読むプラグイン) |
| 独自の検索エンジンを追加する | [エンジンのプラグイン](#エンジンのプラグイン) |
| 別のストレージに配信する | [デプロイ先のプラグイン](#デプロイ先のプラグイン) |

## 設定を決めるプラグイン

`static-db-builder/config` の `ConfigPlugin`（`name` と `config()`）を実装し、`sdb.config.ts` の `plugins` に渡します。

```ts
import type { ConfigPlugin } from "static-db-builder/config"
import { exact } from "static-db-builder/engine/parquet"

export const defaults = (): ConfigPlugin => ({
  name: "defaults",
  config(written) {
    return {
      indexes: () => ({ items: { byId: exact("id") } }),
      ...(written.manifest ? {} : { manifest: "index.json" }),
    }
  },
})
```

- `sdb.config.ts` に明示された設定は常にプラグインより優先されます。
- 2 つのプラグインが同じ設定を返すとエラーになります。
- `indexes`、`queries`、`select` はキー単位でマージされるため、複数のプラグインが別テーブルの検索定義を追加できます。
- 元データの列構成などから検索定義を生成する場合は `indexes` を関数として返します（`sdb versions list` と `sdb versions deploy` では呼ばれません）。

## 元データを読むプラグイン

`static-db-builder/build` の `SourcePlugin` として `snapshot()` を実装し、元データを DuckDB のリレーションとして返します。JSON Lines を読む例:

```ts
// jsonl.ts
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { describeSource, type SourcePlugin } from "static-db-builder/build"

export const jsonl = (path: string): SourcePlugin => ({
  async snapshot({ db, table = "input" }) {
    const version = createHash("sha256").update(await readFile(path)).digest("hex")
    const relation = `read_json('${path.replaceAll("'", "''")}', format = 'newline_delimited')`
    const schema = await describeSource(db, relation)
    return { version, primary: table, tables: { [table]: { relation, schema } } }
  },
})
```

`sdb.config.ts` で `source: jsonl("./items.jsonl")` と指定します。`snapshot()` はビルドごとに 1 回呼ばれ、複数テーブルを返す場合は同一時点のスナップショットである必要があります。SDB は返された SQL リレーションを実行するため信頼できるプラグインのみ使用してください。

### `snapshot()` の入出力

- **引数**: `db`（ビルド用 DuckDB 接続）、`table` / `requested`（`indexes` の主テーブルと要求された他テーブル名。少なくともこれらを返す）、`outDir`（公開用のインデックス出力ディレクトリ。元データを書き込まないこと）。
- **返り値**:
  - `version`: ハッシュやバージョン ID などのデータ内容識別子。
  - `createdAt`（省略可）: 作成日時文字列（[manifest](client.md#manifest) の `sourceCreatedAt` になる）。
  - `primary`: `tables` 内の主テーブル名（`table` が渡された場合はその値を使う）。
  - `tables`: テーブル名ごとの `{ relation, schema, untyped?, stored?, bytes? }`:
    - `relation`: SQL の `FROM` 句に置ける式（テーブル名や `read_json(...)` など）。削除行や列名変更を反映済みの結果とする。
    - `schema`: `describeSource(db, relation)` の戻り値。
    - `untyped`（省略可）: 生テキストとして読んだ列名配列。[CSV](config.md#列の型) と同様に SDB が値から型推論する。
    - `stored`（省略可）: DB に実体化されたテーブルなら `true`（マルチスレッド読み取りを有効化）、ビューなら省略。
    - `bytes`（省略可）: ファイル数見積もり用のテーブルサイズ（バイト数）。

## エンジンのプラグイン

エンジンはビルド時にインデックスファイルを生成し、アプリ側で読み取ってクエリを実行します（`exact()` や `query()` は Parquet エンジンに属します）。

| エンジンの役割 | SDB の役割 |
|---|---|
| インデックスファイルの書き込み・読み取り | 元データの列型の推論と検証 |
| ファイル形式と分割方式の決定 | 配信先のファイル数・サイズ上限の強制 |
| 検索オプションの定義 | アプリ用の型付きコード（`sdb.generated.ts`）生成 |

エンジンは `static-db-builder/plugin` の `EnginePlugin` を実装し、`name`、`compile(input)`、および任意の `validate(settings)`（元データ読み取り前の設定検証）と `alternatives(input)`（`sdb optimize` 用の候補提示）を持ちます。設定用の検索関数は `plugin` を指す `SearchSetting` を返します。

### 例

ビルド専用コードがアプリに混入しないよう、クライアント側とビルド側を 2 ファイルに分けます。

クライアント側（`count-client.ts`）:

```ts
import { separate, type LogicalSchema, type SeparateIndex } from "static-db-builder/plugin"

const engine = separate("count")

export const count = <Id extends string>(logical: LogicalSchema, id: Id) => ({
  engine,
  logical,
  contract: { id },
  bind: ({ files }: Parameters<SeparateIndex["bind"]>[0]) =>
    ({
      [id]: async () => Number(new TextDecoder().decode((await files("count.txt"))!)),
    }) as Record<Id, () => Promise<number>>,
})
```

設定・ビルド側（`count.ts`）:

```ts
import { writeFile } from "node:fs/promises"
import { callOf, type EnginePlugin, type SearchSetting, type SeparateIndex } from "static-db-builder/plugin"
import { count as client } from "./count-client.ts"

const plugin: EnginePlugin = {
  name: "count",
  async compile({ tables, reference, use }) {
    const indexes: Record<string, SeparateIndex> = {}
    const code: Record<string, string> = {}
    for (const [table, { schema, searches }] of Object.entries(tables)) {
      const [id, ...others] = Object.keys(searches)
      if (others.length) throw Error("Write count() once for " + table)
      indexes[table] = {
        ...client(schema, id),
        async write({ db, rows, out }) {
          const result = await db.runAndReadAll("select count(*) from " + rows)
          await writeFile(out + "/count.txt", String(result.value(0, 0)))
        },
      }
      const logical = `${use("static-db-builder/plugin", "logicalOf")}(${reference(table)})`
      code[table] = `${use("../count-client.ts", "count")}(${logical}, ${JSON.stringify(id)})`
    }
    return { indexes, code: { indexes: code } }
  },
}

export const count = (): SearchSetting => ({ plugin, code: callOf("./count.ts", "count") })
```

`sdb.config.ts` とアプリでの利用例:

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { count } from "./count.ts"

indexes: { items: { byId: exact("id"), total: count() } }
```

```ts
await db.items.total() // 2
```

`use()` のパスは `sdb.generated.ts` 基準、`callOf()` のパスは `sdb.config.ts` 基準で解決されます。npm 公開パッケージでは両方にパッケージ名を指定してください。

### エンジン実装時のポイント

- **フォーマットバージョン**: 後方互換のないファイル形式変更時は `separate("count", 2)` のようにバージョンを上げます。不一致のクライアントは即座にエラーを返します。
- **上限の遵守**: `write()` には `limits`（最大ファイルサイズ、最大読み取りデータ量、残ファイル枠、HTTP Range 対応有無）が渡されます。合計が配信先の上限を超えるとビルドが失敗します。Parquet テーブルは最後に書かれ、残り枠に合わせて調整されます。
- **部分読み取り**: `bind()` は常に `files(path)` を受け取り、対応環境では `range(path, offset, length)` も受け取ります。両方の読み取りが `onRead` と [`check`](../guides/check.md) で計測されます。
- **`check` 対応**: `check` は Node.js 上で `baseURL` なしに実行されるため、ブラウザ向けライブラリを使うエンジンも Node.js で動作させてください。
- **列名の型補完**: `defineConfig<Rows>()` で列名を補完できるよう、`NoInfer` を使って検索関数を型付けします。

```ts
export function mySearch<K extends string>(column: NoInfer<K>): SearchSetting<K>
```

- **`sdb benchmark` のコード出力**: 返り値に `code: callOf("module", "fn", args)` を付けると、`sdb benchmark` が設定ファイルに貼り付け可能なコードを表示します。
- **`sdb optimize` 対応**: `alternatives(input)`（全検索定義、ビルドの `details`、配信先上限を受け取る）から候補 `{ name, about, searches, of, sameFiles? }` を返します。
  - `name` / `about`: 候補名とトレードオフの 1 行説明。
  - `searches`: 置き換える検索定義。`of` に対象パス（例: `"indexes.items.byId"`）を指定すると同一検索の候補どうしは組み合わされません。
  - `sameFiles`: ファイル内容を変えず読み取り方法だけ変える場合は `true`（再ビルドを省略して計測）。
  - 検索結果が 1 件でも異なる候補は SDB が除外します。別エンジンの代替を提案する（または提案を受ける）場合は、同一入力に同一行を返す契約文字列 `returns`（例: `"exact:id"`）を使います。

### 項目

#### `compile(input)`

| 入出力 | 項目 |
|---|---|
| 入力 | `tables`（テーブルごとの `{ schema, searches }`、`schema` は `{ kind, nullable }` 形式）、`queries`（トップレベル `queries` の対象項目）、`use(module, name)`（`sdb.generated.ts` に衝突回避済み import を追加）、`reference(table, column?)`（テーブルまたは列の参照コードを生成） |
| 出力 | `indexes`（テーブルごとの `SeparateIndex`）、`code`（`{ indexes, queries }`）、省略可 `queries`（`{ engine, client }` のマップ。独自 [`Engine`](#engine-と-enginebuilder) が必要）、省略可 `rules`（`{ japanese: 1 }` などの規則バージョン。変更時は `sdb build --update` が必要）、省略可 `builder`（テーブル単位の `write()` を置き換える [`EngineBuilder`](#engine-と-enginebuilder)） |

#### `SeparateIndex`

| 項目 | 説明 |
|---|---|
| `engine` | `separate()` の戻り値 |
| `logical` | テーブルの列型（アプリ側コードでは `static-db-builder/plugin` の `logicalOf(table)` で取得） |
| `contract` | ファイル内容に影響する設定を JSON シリアライズ可能な値で指定（省略可）。不一致時はファイルを読まずにエラーになる |
| `write({ db, rows, out, limits })` | DuckDB 接続 `db` でテーブル `rows` を読み、`out` に 1 つ以上のファイルを出力（ファイル名は半角英数字・`_`・`.`・`-`）。返したオブジェクトは manifest に記録される |
| `bind({ files, range, baseURL, remember, layout, name, shared })` | 検索メソッドのオブジェクトを返す。`layout` は `write()` の戻り値。`remember(key, load)` でデコード済みメタデータをクライアント単位（[`memory`](client.md#リクエストの間でバージョンを再利用する) 利用時はバージョン単位）にキャッシュ可能。`name` は設定で指定したテーブル名。`shared` は同じクライアント内で同一エンジンのテーブルが共有する `Map` |
| `verify(published, next)` | [指定したインデックスとの比較](../guides/check.md#指定したインデックスと比較する)前に 2 つの `write()` 戻り値を受け取るフック（省略可）。比較不可なら例外をスロー |

### Engine と EngineBuilder

複数テーブルを同一ファイルにまとめる場合やトップレベル `queries` に対応する場合のみ実装します。

- **`Engine`**（ランタイム側、`separate()` の代わりに `engine` へ指定）:
  - `name`（半角英小文字・数字・`-`）、`format`（フォーマットバージョン）、`open(indexes, context, queries)`（`{ indexes, queries }` を返す）。
  - `context` の型は `OpenContext`。`files`、`range`、`baseURL`、`remember`（パスはエンジンフォルダ起点）に加え、`destination`（デプロイ先とパス）、`metadata`（ビルド時 `metadata()` の Promise）、`ready`（通信なしで `metadata` が利用可能か）、`preload`（先読み対象名の `Set` または `undefined`）、`shared`（`memory` が渡されたか）を持つ。
- **`EngineBuilder`**（ビルド側、`compile()` の `builder` として返す）:
  - `start(setup)` は `db`、`destination`、`version`、`limits`、`sourceBytes` を受け取り、書き込み関数 `(ctx: WriteContext) => Promise<Written>` を返す（決定性確認のため 2 回呼ばれる場合がある）。
  - 省略可能なフック: `adjustsFiles`（残りファイル枠に合わせて分割し最後に実行するなら `true`）、`verify(metadata, destination, candidate)`、`startup(metadata, destination)`（比較時に計上する起動時ファイルパスまたは `null`）、`compare(before, after, sentinels, growth)`（単一エンジン時の独自比較条件。既定を使うなら `false`）。
- **`WriteContext`**（`start()` が返す関数の引数）: `out`（出力フォルダ）、`temp`（ビルド後に自動削除される作業フォルダ）、`rows(table)`（SQL の `FROM` 句用テーブル名）、`copied`（SDB が実体化済みのテーブル集合）、`usedFiles`（`limits.maxFiles` のうち消費済みのファイル数）、`verify`（全行検証を行うか）。
- **`Written`**（書き込み関数の戻り値。`metadata` 以外は省略可）: `metadata()`（全ファイル検査後に呼ばれる manifest メタデータ生成）、`inspect(path, data)`（ファイル検査と集計グループ名返却）、`expected`（`inspect` 対象外ファイルのバイト数マップ）、`count`（出力ファイル数）、`preload`（`open()` に渡す名前）、`constrained`（上限で削減されたテーブルの `{ requested, planned }`）、`details` / `checked`（ビルド結果への追加オブジェクト）、`verifyMs`（行検証の所要ミリ秒）。

## デプロイ先のプラグイン

`sdb.config.ts` の `host` に `static-db-builder/config` の `HostPlugin` を渡します。

```ts
import type { HostPlugin, Storage } from "static-db-builder/config"

export const customHost = (): HostPlugin => ({
  delivery: "versioned",
  maxFiles: null,
  maxFile: 1024 ** 3,
  range: true,
  storage(use): Storage {
    const timeoutMs = use === "search" ? 5_000 : 60_000
    return {
      async read(path, range) { /* { data, etag } または null を返す */ },
      async write(path, data, { type, cache, expected }) { /* 条件付き書き込みの結果を boolean で返す */ },
      async list(prefix) { /* { path, bytes }[] を返す */ },
      async remove(path) { /* 存在すれば削除する */ },
    }
  },
})
```

| 項目 | 説明 |
|---|---|
| `delivery`、`maxFiles`、`maxFile`、`range` | 必須の配信先仕様。[上限](hosts.md#上限)を参照 |
| `reserveFiles` | `maxFiles` のうちサイトの他ファイル用に予約する数（省略可） |
| `directory` | ローカルの出力先フォルダ（省略可。既定値: `./public/sdb`、`delivery` が `"versioned"` なら `./.sdb/build/data`） |
| `storage(use)` | `sdb deploy`、`sdb versions`、サーバー側 `from` で使う `Storage` を返す。`use` が `"search"` の場合はデプロイ時より短い読み取りタイムアウトを設定する |

### `Storage` のメソッド

パスはインデックスルート起点の `/` 区切りです。

| メソッド | 説明 |
|---|---|
| `read(path, range)` | `{ data, etag }`（`data` は `ArrayBuffer`）または存在しない場合は `null` を返す。`range`（`{ offset, length }`）指定時はその範囲のみ返す |
| `write(path, data, { type, cache, expected })` | `Content-Type`（`type`）と `Cache-Control`（`cache`）を付けて書き込み `true` を返す。`expected` の条件を満たさない場合は何も書かず `false` を返す |
| `list(prefix)` | `prefix` 配下の全ファイルを `{ path, bytes }[]` で返す |
| `remove(path)` | ファイルを削除する（存在しない場合は何もしない） |

`expected` は同時デプロイによる上書きを防ぐ条件です。

- **ETag 文字列**: 現在の ETag が一致する場合のみ書き込む。
- **`null`**: オブジェクトが存在しない場合のみ書き込む。
- **省略**: 無条件に上書きする。

ETag 比較と書き込みは、ストレージ側の条件付き書き込み API を使い 1 回の原子操作で行ってください（事前読み取りと書き込みを分けると競合で上書きされるおそれがあります）。
