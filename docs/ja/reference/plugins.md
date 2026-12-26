---
description: 設定・元データ・エンジン・デプロイ先のプラグインを作る。
sidebar:
  order: 6
---

# プラグインを作る

SDB の部品は、元データを読む source、インデックスを作って読む engine、インデックスを置く host の 3 種類です。ほかに、設定の一部を決めるプラグインがあります。どれも決まった形のオブジェクトなので、自分で作れます。

## 設定を決めるプラグイン

`plugins` に入れるプラグインは、`name` と、設定の一部を返す `config()` を持つオブジェクトです。型は `static-db-builder/config` の `ConfigPlugin` です。`config()` は、`sdb.config.ts` に書かれた設定を受け取ります。

- `sdb.config.ts` に書いた設定は、プラグインの設定より優先されます。
- 2 つのプラグインが同じ設定を返したときは、エラーになります。
- `indexes`、`queries`、`select` では、この 2 つの規則を中の項目ごとに当てはめます。たとえば、2 つのプラグインが `indexes` に別々のテーブルの検索を追加できます。
- 元データを調べて `indexes` を決める場合は、`indexes` に関数を書きます。`sdb versions list` と `sdb versions deploy` はこの関数を呼ばないので、元データがなくても前のバージョンに戻せます。

## 元データを読むプラグイン

別の形式の元データを読む場合は、`static-db-builder/build` の `SourcePlugin` を実装します。次の例は、JSON Lines のファイルを読みます。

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

設定には `source: jsonl("./items.jsonl")` と書きます。`snapshot()` はビルドごとに 1 回呼ばれます。接続 `db` から読める DuckDB のリレーションとしてテーブルを返し、すべてのテーブルを同じバージョンのデータにします。SDB は返された SQL を実行するので、信頼できるプラグインだけを使ってください。

`snapshot()` は次の項目を受け取ります。

| 項目 | 内容 |
|---|---|
| `db` | ビルドで使う DuckDB の接続 |
| `table`、`requested` | `indexes` の最初のテーブルと、それ以外のテーブルの名前。少なくともこれらのテーブルを返す |
| `schema` | 設定の `schema` |
| `outDir` | インデックスのフォルダ。公開されるので、元データを書かない |

返り値の項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `version` | ハッシュやバージョンの ID のように、データの内容を識別する文字列 |
| `createdAt` | このバージョンが作られた日時。省略できる。[manifest](client.md#manifest) の `sourceCreatedAt` になる |
| `primary` | 主となるテーブルの名前。`tables` に含まれている必要がある。`table` が渡されたときは、その値を使う |
| `tables` | 名前ごとのテーブル。次の表を参照 |

それぞれのテーブルは、次の項目を持ちます。

| 項目 | 内容 |
|---|---|
| `relation` | SQL の `FROM` の後に書くもの。テーブルの名前や `read_json()` の呼び出しなど。削除された行と列名の変更は、返す前に反映する |
| `schema` | 列の情報。`describeSource(db, relation)` の返り値を渡す |
| `untyped` | 元の文字のまま読んだ列の名前。[CSV](config.md#列の型) と同じように、SDB が値から型を決める。省略できる |
| `stored` | ビューではなく、データベースに保存されたテーブルなら `true`。SDB が複数のスレッドで読む。省略できる |
| `bytes` | テーブルのサイズ（バイト数）。ファイルの数の見積もりに使う。省略できる |

型には `unnamed` と `reusableFiles` もあります。付属の元データの関数が使う項目なので、指定しないでください。

## エンジンのプラグイン

`exact()` や `query()` は、Parquet のエンジンの関数です。エンジンは、インデックスのファイルを作り、アプリから読むプラグインです。ファイルの形式、分け方、読み方、検索の設定はエンジンが決めます。SDB は元データの列の型を決め、エンジンが作ったファイルの数と容量を検査し、アプリ用のコードを生成します。

別の形式で保存するエンジンは、`static-db-builder/plugin` の `EnginePlugin` に合わせて作ります。設定に書く関数は、`plugin` とプラグイン独自の設定を持つオブジェクトを返します。

| 関数 | 内容 |
|---|---|
| `validate(settings)` | 元データを読む前に、設定の誤りを調べる。省略できる |
| `compile(input)` | テーブルの列と設定から、ビルドで使うインデックスの宣言と、生成するコードを返す |
| `alternatives(input)` | 同じ結果を返すはずのほかの設定を返す。`sdb optimize` がビルドして測る。省略できる |

- インデックスの宣言は、`engine`、ファイルを書く `write`、アプリで検索の関数を返す `bind` を持つオブジェクトです。型は `SeparateIndex` です。`engine` には `separate("名前")` の返り値を指定します。
- ファイルの形式を変えて以前のインデックスを読めなくする場合は、`separate("名前", 2)` のように番号を上げます。番号の違うインデックスをアプリが開くと、エラーになります。
- 生成するコードで使う関数は、`input.use("モジュール", "関数名")` で読み込みます。返り値が、コードに書く名前です。別のプラグインが同じ名前の関数を読み込む場合は、SDB が `exact2` のような別名を付けます。
- `write` には、1 ファイルのサイズ、1 回の読取量、残りのファイル数の上限、範囲を指定して読めるデプロイ先かどうかを `limits` で渡します。Parquet のテーブルは最後に書き、残ったファイル数の範囲で分割数を決めます。合計がデプロイ先の上限を超えると、ビルドを止めます。
- `bind` には、ファイル全体を読む `files(path)` を渡します。アプリが `createClient` に `range` を渡した場合は、ファイルの一部を読む `range(path, offset, length)` も渡します。どちらで読んだ量も `onRead` と検索の検査で数えます。
- 設定に書く関数の返り値に `code: callOf("モジュール", "関数名", 引数)` を追加すると、`sdb benchmark` が `sdb.config.ts` に書くコードを表示できます。`callOf` は `static-db-builder/plugin` から読み込みます。`code` がない場合は、ベンチマークのファイルから写すように表示します。
- `alternatives` には、設定のすべての検索、出発点の設定でビルダーが `details` として返した値、デプロイ先の上限を渡します。候補には、`name`、利点と欠点を 1 行で書いた `about`、置き換える検索を表す `searches` を持たせます。`of` には、候補が属する検索を `"indexes.items.byId"` のように書きます。同じ検索の候補どうしは、組み合わせません。インデックスのファイルが 1 バイトも変わらず、クライアントの読み方だけが変わる候補（`access` の設定など）には、`sameFiles: true` を付けます。SDB は、ビルド済みのファイルでその候補を測り、もう一度ビルドしません。結果が 1 件でも違う候補は SDB が外すので、結果を変えない設定だけを返してください。
- ほかのエンジンが検索を置き換えられるようにするには、設定に書く関数の返り値に `returns` を追加します。`returns` は、検索が返すものを表す `"exact:id"` のような文字列です。同じ文字列を持つ 2 つの設定は、同じ呼び出しに同じ行を返さなければなりません。各エンジンの `alternatives` は、すべてのエンジンの設定を受け取るので、対応できる `returns` を持つ検索に自分の検索を候補として出せます。
- 設定で列名を補完できるようにするには、検索の関数を `<K extends string>` とし、列名の引数を `NoInfer<K>`、返り値を `SearchSetting<K>` にします。
- `check` の検索は Node.js で実行します。ブラウザ用のライブラリを使うエンジンは、`baseURL` が渡されないときに Node.js で動かす方法も用意してください。
- ファイルは、ビルドのフォルダの中の `<engine の名前>/<表>/` に置きます。[ファイルの配置](internals.md#ファイルの配置)を参照してください。`manifest.json` の `engines` には、engine の名前ごとに形式の番号とプラグインが書いた情報を記録します。
- 複数のテーブルのファイルをまとめて配置する場合は、`Engine` と `EngineBuilder` を実装します。Parquet のエンジンはこの方法で作っています。

### 例

テーブルの行数をテキストのファイルに保存するエンジンです。アプリがビルド用のコードを読み込まないように、ファイルを 2 つに分けます。1 つ目はアプリで使います。

```ts
// count-client.ts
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

2 つ目は設定で使います。`write()` を追加し、1 つ目を呼ぶコードを生成します。

```ts
// count.ts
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

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { count } from "./count.ts"

indexes: { items: { byId: exact("id"), total: count() } }
```

```ts
await db.items.total() // 2
```

`use()` と `callOf()` に渡したモジュールのパスは、そのままファイルに書かれます。`use()` のパスは生成されるファイルのフォルダから、`callOf()` のパスは設定ファイルのフォルダから始めます。公開したパッケージの場合は、パッケージの名前を書きます。

1 つのテーブルに、別のエンジンの検索を並べて書けます。

```ts
indexes: { articles: { byId: exact("id"), search: pagefind({ /* … */ }) } }
```

### 項目

`compile(input)` は次の項目を受け取ります。

| 項目 | 内容 |
|---|---|
| `tables` | このプラグインの検索。テーブルごとに `{ schema, searches }` の形で入る。`schema` には、`{ id: { kind: "integer", nullable: false } }` のように全列の型が入る |
| `queries` | 設定の `queries` に書かれた、このプラグインの検索 |
| `use(module, name)` | 生成するファイルで `name` を import し、コードに書く名前を返す |
| `reference(table, column)` | 宣言したテーブルを指すコードを返す。`column` を渡すと、その列を指すコードを返す |

返り値の項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `indexes` | テーブルごとのインデックスの宣言 |
| `queries` | `queries` の検索の宣言。名前ごとに、`engine` と、検索を返す `client()` を持つ。自分で作った `Engine` が必要。省略できる |
| `code` | 同じ宣言を表すコード。`{ indexes, queries }` の形で返す |
| `rules` | 結果を左右する規則のバージョン。`{ japanese: 1 }` のように名前ごとに番号を書く。番号が変わると、`sdb build --update` を実行するまで次のビルドが止まる。省略できる |
| `builder` | `EngineBuilder`。省略できる。省略すると、SDB が宣言ごとに `write()` を呼ぶ |

`SeparateIndex` の項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `engine` | `separate()` の返り値 |
| `logical` | テーブルの列の型。生成するコードでは、`static-db-builder/plugin` の `logicalOf(table)` で取り出せる |
| `contract` | ファイルの内容を左右する設定。JSON で表せるデータで書く。違う設定で作られたアプリは、ファイルを読まずにエラーにする。省略できる |
| `write({ db, rows, out, limits })` | DuckDB の接続 `db` でリレーション `rows` を読み、フォルダ `out` に 1 つ以上のファイルを書く。ファイル名に使えるのは、半角の英数字と `_`、`.`、`-`。オブジェクトを返すと、SDB が manifest に入れる |
| `bind({ files, range, baseURL, remember, layout })` | 検索の関数を名前ごとに持つオブジェクトを返す。`layout` は `write()` が返した値。`remember(key, load)` は、`load` をクライアントごとに 1 回だけ呼ぶ。アプリが [`memory`](client.md#リクエストの間でバージョンを再利用する) を渡した場合は、バージョンごとに 1 回だけ呼ぶ |
| `verify(published, next)` | [前回のインデックスとの比較](../guide/check.md#指定したインデックスと比較する)の前に、公開中のインデックスと新しいインデックスで `write()` が返した値を比較する。比較できない組み合わせなら例外を投げる。省略できる |

### Engine と EngineBuilder

複数のテーブルでファイルを共有するエンジンや、`queries` に書く検索を持つエンジンでは、この 2 つを実装します。多くのエンジンでは必要ありません。

`Engine` はアプリで動きます。それぞれの宣言の `engine` に、`separate()` の返り値の代わりに指定します。

| 項目 | 内容 |
|---|---|
| `name`、`format` | 半角の英小文字、数字、`-` で書いたエンジンの名前と、ファイルの形式の番号 |
| `open(indexes, context, queries)` | エンジンのすべての検索をまとめて開き、`{ indexes, queries }` の形で返す |

`context` の型は `OpenContext` です。`bind()` と同じ `files`、`range`、`baseURL`、`remember` があり、パスはエンジンのフォルダから始まります。ほかに次の項目があります。

| 項目 | 内容 |
|---|---|
| `destination` | インデックスのデプロイ先とフォルダ |
| `metadata` | ビルドで `metadata()` が返した値の Promise |
| `ready` | 通信をせずに `metadata` を使えるかどうか |
| `preload` | ビルドが `preload` として返した名前の `Set`。クライアントが読んでいないときは入らない |
| `shared` | アプリが `memory` を渡したかどうか |

`EngineBuilder` はビルドで動きます。`compile()` から `builder` として返します。

| 項目 | 内容 |
|---|---|
| `start(setup)` | `db`、`destination`、`version`、`limits`、`sourceBytes` を受け取り、ファイルを書く関数を返す。2 回の結果が同じかを調べるために、SDB がその関数を 2 回呼ぶことがある |
| `adjustsFiles` | ほかのエンジンが残したファイル数に合わせて分け方を決めるエンジンでは `true`。ほかのエンジンの後に書く。省略できる |
| `verify(metadata, destination, candidate)` | 宣言が既存のインデックスと合わなければ例外を投げる。省略できる |
| `startup(metadata, destination)` | クライアントが最初の検索の前に読むパスか、`null` を返す。比較で読取量に数える。省略できる |
| `compare(before, after, sentinels, growth)` | エンジンがこれだけのときに、比較で許す増加の条件を置き換える。`false` を返すと既定の条件を使う。省略できる |

`start()` が返す関数は、`WriteContext` を受け取ります。

| 項目 | 内容 |
|---|---|
| `out` | エンジンのファイルを書くフォルダ |
| `temp` | 作業用のファイルを置くフォルダ。ビルドの後に SDB が削除する |
| `rows(table)` | テーブルの行を読むリレーションの名前を返す |
| `copied` | すでにビルドの中にコピーされているリレーション。もう一度コピーする必要がない |
| `usedFiles` | `limits.maxFiles` のうち、すでに使ったファイルの数 |
| `verify` | 書いた行をすべて検査するかどうか |

返り値の型は `Written` です。必須の項目は `metadata` だけです。

| 項目 | 内容 |
|---|---|
| `metadata()` | manifest に入れるオブジェクトを返す。`inspect` がすべてのファイルを調べた後に呼ばれる |
| `inspect(path, data)` | ファイルを検査し、集計するグループの名前を返す |
| `expected` | `inspect` で調べないファイル。パスごとにサイズをバイト数で書く |
| `count` | 書いたファイルの数 |
| `preload` | `open()` に `preload` として渡す名前 |
| `constrained` | 上限のために、ファイルを予定より減らしたテーブル。名前ごとに `{ requested, planned }` を書く。ビルドが警告を表示する |
| `details`、`checked` | ビルドの結果に追加するオブジェクト |
| `verifyMs` | 行の検査にかかった時間（ミリ秒） |

## デプロイ先のプラグイン

ほかのデプロイ先を使う場合は、`HostPlugin` 型のオブジェクトを `host` に書きます。型は `static-db-builder/config` から読み込めます。

| 項目 | 内容 |
|---|---|
| `delivery`、`maxFiles`、`maxFile`、`range` | 必須。[上限](hosts.md#上限)を参照 |
| `reserveFiles` | `maxFiles` のうち、ほかのファイルのために残す数。省略できる |
| `directory` | ビルドがインデックスを書くローカルのフォルダ。省略できる。既定は `./public/sdb`、`delivery` が `"versioned"` のときは `./.sdb/build/data` |
| `storage(use)` | デプロイ先のファイルの読み書き、一覧の取得、削除をする関数を返す。`sdb deploy`、`sdb versions`、`hostFiles` に必要。ない場合、SDB はファイルを作るだけになる。`hostFiles` から開くとき、`use` は `"search"` になる。このときは、デプロイのときより早く読み込みを諦める |

`storage()` は `Storage` 型のオブジェクトを返します。パスはインデックスの一番上の階層から始まり、区切りは `/` です。

| 関数 | 内容 |
|---|---|
| `read(path, range)` | `{ data, etag }` を返す。ファイルがなければ `null` を返す。`data` は `ArrayBuffer`。`range` は `{ offset, length }` で、渡されなければファイル全体を返す |
| `write(path, data, { type, cache, expected })` | ファイルを書いて `true` を返す。`type` は Content-Type、`cache` は `Cache-Control` の値。`expected` が ETag なら、ファイルの ETag が同じ場合だけ書く。`null` なら、ファイルがない場合だけ書く。条件に合わなければ、何も書かずに `false` を返す |
| `list(prefix)` | フォルダ `prefix` の下にあるすべてのファイルを `{ path, bytes }[]` の形で返す |
| `remove(path)` | ファイルを削除する。ファイルがなければ何もしない |

`sdb deploy` は、`expected` を付けた `write()` でバージョンを切り替えます。デプロイ先の側で、比較と書き込みを 1 つの操作として行う必要があります。先に調べてから書く方法では、同時に実行した 2 つのデプロイが互いに上書きすることがあります。
