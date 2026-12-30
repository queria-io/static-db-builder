---
description: 設定・元データ・エンジン・デプロイ先のプラグインを作る。
sidebar:
  order: 6
---

# プラグイン開発

SDB が対応していないデータの形式、検索、ストレージを使いたいときは、プラグインを作ります。

| 作りたいもの | プラグイン |
|---|---|
| 設定の一部を自動で書く | [設定を決めるプラグイン](#設定を決めるプラグイン) |
| 別の形式のデータを読む | [元データを読むプラグイン](#元データを読むプラグイン) |
| 別の方法で検索する | [エンジンのプラグイン](#エンジンのプラグイン) |
| 別のストレージに置く | [デプロイ先のプラグイン](#デプロイ先のプラグイン) |

## 設定を決めるプラグイン

`name` と `config()` を持つオブジェクトを作り、設定の `plugins` に書きます。`config()` は、`sdb.config.ts` に書かれた設定を受け取り、追加する設定を返します。型は、`static-db-builder/config` の `ConfigPlugin` です。

- `sdb.config.ts` に書いた設定は、プラグインの設定より優先されます。
- 2 つのプラグインが同じ設定を返したときは、エラーになります。
- `indexes`、`queries`、`select` では、中の項目ごとに確認します。2 つのプラグインが、別々のテーブルの検索を `indexes` に追加できます。
- 元データの列などを見て検索を決めるときは、`indexes` に関数を書きます。`sdb versions list` と `sdb versions deploy` は、この関数を呼びません。

## 元データを読むプラグイン

元データを DuckDB のテーブルとして返す `snapshot()` を書きます。型は、`static-db-builder/build` の `SourcePlugin` です。次の例は、JSON Lines のファイルを読みます。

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

設定には `source: jsonl("./items.jsonl")` と書きます。

`snapshot()` は、ビルドのたびに 1 回呼ばれます。複数のテーブルを返すときは、同じ時点のデータにしてください。SDB はプラグインが返した SQL を実行するので、信頼できるプラグインだけを使ってください。

`snapshot()` は次の項目を受け取ります。

| 項目 | 内容 |
|---|---|
| `db` | ビルドで使う DuckDB の接続 |
| `table`、`requested` | `indexes` の最初のテーブルと、それ以外のテーブルの名前。少なくともこれらのテーブルを返す |
| `outDir` | インデックスのフォルダ。公開されるので、元データを書かない |

返り値の項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `version` | ハッシュやバージョンの ID のように、データの内容を識別する文字列 |
| `createdAt` | このバージョンが作られた日時。省略できる。[manifest](client.md#manifest) の `sourceCreatedAt` になる |
| `primary` | 主となるテーブルの名前。`tables` にある名前にする。`table` を受け取ったときは、その値にする |
| `tables` | テーブルの名前と、その内容 |

`tables` の中のテーブルには、次の項目を書きます。

| 項目 | 内容 |
|---|---|
| `relation` | SQL の `FROM` の後に書くもの。テーブルの名前や `read_json()` の呼び出しなど。削除された行や、名前の変わった列があるときは、反映した結果を返す |
| `schema` | 列の情報。`describeSource(db, relation)` の返り値を渡す |
| `untyped` | 元の文字のまま読んだ列の名前。[CSV](config.md#列の型) と同じように、SDB が値から型を決める。省略できる |
| `stored` | データベースに保存したテーブルなら `true`、ビューなら書かない。`true` のとき、SDB は複数のスレッドで読む。省略できる |
| `bytes` | テーブルのサイズ（バイト数）。ファイルの数の見積もりに使う。省略できる |

型には `unnamed` と `reusableFiles` もありますが、SDB の中で使うものなので、書かないでください。

## エンジンのプラグイン

エンジンは、インデックスのファイルを作り、アプリでそれを読んで検索します。`exact()` や `query()` は、Parquet のエンジンの関数です。

エンジンと SDB は、次のように分担します。

| エンジンがすること | SDB がすること |
|---|---|
| ファイルを書く、読む | 元データの列の型を決める |
| ファイルの形式と分け方を決める | ファイルの数とサイズが上限に収まるかを確認する |
| 検索の設定を決める | アプリが使うコードを作る |

エンジンの型は、`static-db-builder/plugin` の `EnginePlugin` です。`name` と、次の関数を持ちます。

| 関数 | 内容 |
|---|---|
| `compile(input)` | テーブルの列と設定を受け取り、ファイルの書き方と読み方、アプリが使うコードを返す |
| `validate(settings)` | 元データを読む前に、設定の誤りを見つける。省略できる |
| `alternatives(input)` | `sdb optimize` が試す、ほかの設定を返す。省略できる |

設定に書く検索の関数は、`plugin` に自分のエンジンを入れたオブジェクトを返します。

まず、次の例を読んでください。項目の説明は、そのあとにあります。

### 例

テーブルの行数をテキストのファイルに保存し、アプリで読むエンジンです。ビルドのコードがアプリに入らないように、2 つのファイルに分けます。

1 つ目は、アプリで使うファイルです。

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

2 つ目は、設定で使うファイルです。`write()` でファイルを書き、1 つ目のファイルを呼ぶコードを作ります。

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

設定には、ほかの検索と並べて書けます。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { count } from "./count.ts"

indexes: { items: { byId: exact("id"), total: count() } }
```

```ts
await db.items.total() // 2
```

`use()` のパスは、`sdb.generated.ts` があるフォルダを起点に書きます。`callOf()` のパスは、設定ファイルがあるフォルダを起点に書きます。npm で公開したエンジンでは、どちらにもパッケージの名前を書きます。

### ファイルの形式を変える

前のインデックスを読めなくなる変更をしたら、`separate("count", 2)` のように番号を上げます。アプリは、番号の違うインデックスを開くとエラーを出します。

### ファイルの数とサイズを上限に収める

`write` は、`limits` で次の値を受け取ります。1 ファイルのサイズの上限、1 回に読む量の上限、使えるファイルの数、ファイルの一部を読める場所かどうかです。合計が置く場所の上限を超えると、ビルドが止まります。Parquet のテーブルは最後に書くので、残ったファイルの数に合わせて分けます。

### ファイルの一部を読む

`bind` は、ファイル全体を読む `files(path)` を受け取ります。アプリがファイルの一部を読めるときは、`range(path, offset, length)` も受け取ります。どちらで読んだ量も、`onRead` と[検索結果の確認](../guides/check.md)で数えます。

### check に対応する

`check` の検索は、Node.js で実行します。ブラウザ用のライブラリを使うエンジンでは、Node.js でも動くようにしてください。Node.js では `baseURL` が渡されません。

### 設定の列名を補完する

利用者が設定を書くときに列名を補完できるようにするには、検索の関数を次の形にします。

- 型引数を `<K extends string>` にする
- 列名の引数の型を `NoInfer<K>` にする
- 返り値の型を `SearchSetting<K>` にする

### sdb benchmark にコードを表示する

検索の関数の返り値に `code: callOf("モジュール", "関数名", 引数)` を追加すると、`sdb benchmark` が、設定に書くコードを表示します。追加しないと、「ベンチマークのファイルからコピーしてください」という案内を表示します。

### sdb optimize に対応する

`alternatives` で、試してほしい設定の一覧を返します。`alternatives` は、設定にあるすべての検索、ビルドのときに `details` として返した値、置く場所の上限を受け取ります。

| 項目 | 内容 |
|---|---|
| `name` | 設定の名前 |
| `about` | 利点と欠点を 1 行で書いた説明 |
| `searches` | 置き換える検索 |
| `of` | どの検索の設定か。`"indexes.items.byId"` のように書く。同じ検索の設定どうしは、組み合わせて試さない |
| `sameFiles` | ファイルの内容が変わらず、読み方だけが変わる設定では `true`。ビルドをせずに測る |

検索結果が変わらない設定だけを返してください。結果が 1 件でも違う設定は、SDB が候補から外します。

ほかのエンジンの検索の代わりに、自分のエンジンを提案することもできます。検索の関数の返り値にある `returns` を見て、同じ結果を返せるかを判断します。`returns` は、`"exact:id"` のように、何を返すかを表す文字列です。同じ `returns` を持つ検索は、同じ入力に同じ行を返さなければなりません。自分の検索の返り値にも `returns` を追加すると、ほかのエンジンが代わりを提案できます。


### 項目

`compile(input)` は次の項目を受け取ります。

| 項目 | 内容 |
|---|---|
| `tables` | このプラグインの検索。テーブルごとに `{ schema, searches }` の形で入る。`schema` には、`{ id: { kind: "integer", nullable: false } }` のように全列の型が入る |
| `queries` | 設定の `queries` に書かれた、このプラグインの検索 |
| `use(module, name)` | `sdb.generated.ts` に `name` の import を追加し、コードに書く名前を返す。ほかのエンジンと名前が重なると、`exact2` のような別の名前になる |
| `reference(table, column)` | テーブルを表すコードを返す。`column` を渡すと、その列を表すコードを返す |

返り値の項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `indexes` | テーブルごとの `SeparateIndex` |
| `queries` | `queries` に書かれた検索。名前ごとに、`engine` と、検索を返す `client()` を書く。[`Engine`](#engine-と-enginebuilder) を自分で作る必要がある。省略できる |
| `code` | `indexes` と `queries` を作るコード。`{ indexes, queries }` の形で返す |
| `rules` | 検索結果に関わる規則の番号。`{ japanese: 1 }` のように書く。番号を変えると、利用者が `sdb build --update` を実行するまでビルドが止まる。省略できる |
| `builder` | [`EngineBuilder`](#engine-と-enginebuilder)。省略すると、SDB が `SeparateIndex` ごとに `write()` を呼ぶ |

`SeparateIndex` の項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `engine` | `separate()` の返り値 |
| `logical` | テーブルの列の型。アプリが使うコードでは、`static-db-builder/plugin` の `logicalOf(table)` で取得する |
| `contract` | 変えるとファイルの内容が変わる設定。JSON で表せる値で書く。アプリの設定と違うときは、ファイルを読まずにエラーになる。省略できる |
| `write({ db, rows, out, limits })` | DuckDB の接続 `db` で、テーブル `rows` の行を読み、フォルダ `out` に 1 つ以上のファイルを書く。ファイル名に使えるのは、半角の英数字と `_`、`.`、`-`。オブジェクトを返すと、manifest に入る |
| `bind({ files, range, baseURL, remember, layout, name, shared })` | 検索の名前と関数のオブジェクトを返す。`layout` は `write()` が返した値。一度読んだ値を使い続けるときは、`remember(key, load)` を使う。`load` は、クライアントごとに 1 回だけ呼ばれる。アプリが [`memory`](client.md#リクエストの間でバージョンを再利用する) を渡したときは、バージョンごとに 1 回だけ呼ばれる。`name` は表の名前。`shared` は、同じエンジンの表が、クライアントを使うあいだ共有する `Map` |
| `verify(published, next)` | [前回のインデックスとの比較](../guides/check.md#指定したインデックスと比較する)の前に、2 つのインデックスで `write()` が返した値を受け取る。比較できないときは例外を投げる。省略できる |

### Engine と EngineBuilder

複数のテーブルを同じファイルに入れるときや、設定の `queries` に書く検索を作るときは、この 2 つを作ります。多くのエンジンでは必要ありません。

`Engine` は、アプリで動きます。`SeparateIndex` の `engine` に、`separate()` の返り値の代わりに書きます。

| 項目 | 内容 |
|---|---|
| `name`、`format` | 半角の英小文字、数字、`-` で書いたエンジンの名前と、ファイルの形式の番号 |
| `open(indexes, context, queries)` | エンジンのすべての検索をまとめて開き、`{ indexes, queries }` の形で返す |

`context` の型は `OpenContext` です。`files`、`range`、`baseURL`、`remember` は、`bind()` で受け取るものと同じです。パスは、エンジンのフォルダを起点に書きます。ほかに、次の項目があります。

| 項目 | 内容 |
|---|---|
| `destination` | インデックスのデプロイ先とフォルダ |
| `metadata` | ビルドで `metadata()` が返した値の Promise |
| `ready` | 通信をせずに `metadata` を使えるかどうか |
| `preload` | ビルドで `preload` として返した名前の `Set`。クライアントが読んでいないときは `undefined` |
| `shared` | アプリが `memory` を渡したかどうか |

`EngineBuilder` は、ビルドで動きます。`compile()` の返り値の `builder` に書きます。

| 項目 | 内容 |
|---|---|
| `start(setup)` | `db`、`destination`、`version`、`limits`、`sourceBytes` を受け取り、ファイルを書く関数を返す。SDB は、同じ結果になるかを確認するために、その関数を 2 回呼ぶことがある |
| `adjustsFiles` | 残りのファイルの数に合わせて分け方を変えるエンジンでは `true`。ほかのエンジンの後に書く。省略できる |
| `verify(metadata, destination, candidate)` | 設定が既存のインデックスと合わないときに、例外を投げる。省略できる |
| `startup(metadata, destination)` | アプリが最初の検索の前に読むファイルのパスを返す。ないときは `null` を返す。前のインデックスと比較するときに、読む量に含める。省略できる |
| `compare(before, after, sentinels, growth)` | 前のインデックスと比較するときの条件を変える。エンジンが 1 つだけのときに使われる。`false` を返すと、既定の条件を使う。省略できる |

`start()` が返す関数は、`WriteContext` を受け取ります。

| 項目 | 内容 |
|---|---|
| `out` | エンジンのファイルを書くフォルダ |
| `temp` | 作業用のファイルを置くフォルダ。ビルドの後に SDB が削除する |
| `rows(table)` | SQL の `FROM` に書く、テーブルの名前を返す |
| `copied` | SDB がすでにコピーしたテーブル。もう一度コピーする必要はない |
| `usedFiles` | `limits.maxFiles` のうち、すでに使ったファイルの数 |
| `verify` | 書いた行をすべて検査するかどうか |

この関数は、`Written` 型のオブジェクトを返します。`metadata` のほかは省略できます。

| 項目 | 内容 |
|---|---|
| `metadata()` | manifest に入れるオブジェクトを返す。`inspect` がすべてのファイルを調べた後に呼ばれる |
| `inspect(path, data)` | ファイルを確認し、集計するグループの名前を返す |
| `expected` | `inspect` で確認しないファイル。パスごとのサイズをバイト数で書く |
| `count` | 書いたファイルの数 |
| `preload` | `open()` に `preload` として渡す名前 |
| `constrained` | 上限のために、ファイルの数を予定より減らしたテーブル。`{ requested, planned }` を書くと、ビルドが警告を表示する |
| `details`、`checked` | ビルドの結果に追加するオブジェクト |
| `verifyMs` | 行の確認にかかった時間（ミリ秒） |

## デプロイ先のプラグイン

設定の `host` に、`HostPlugin` 型のオブジェクトを書きます。型は `static-db-builder/config` にあります。

| 項目 | 内容 |
|---|---|
| `delivery`、`maxFiles`、`maxFile`、`range` | 必須。[上限](hosts.md#上限)を参照 |
| `reserveFiles` | `maxFiles` のうち、サイトのほかのファイルのために残す数。省略できる |
| `directory` | ビルドがインデックスを書くローカルのフォルダ。省略できる。既定は `./public/sdb`、`delivery` が `"versioned"` のときは `./.sdb/build/data` |
| `storage(use)` | ファイルを読む、書く、一覧にする、削除する関数を返す。`sdb deploy`、`sdb versions`、アプリの `from` で使うときに必要。アプリで使うとき、`use` は `"search"` になる。検索を長く待たせないように、読み取りのタイムアウトをデプロイのときより短くする |

`storage()` は `Storage` 型のオブジェクトを返します。パスはインデックスのフォルダを起点にし、`/` で区切ります。

| 関数 | 内容 |
|---|---|
| `read(path, range)` | `{ data, etag }` を返す。`data` は `ArrayBuffer`。ファイルがなければ `null` を返す。`range`（`{ offset, length }`）を受け取ったときは、その部分だけを返す |
| `write(path, data, { type, cache, expected })` | ファイルを書いて `true` を返す。`type` は `Content-Type`、`cache` は `Cache-Control` の値。`expected` の条件に合わないときは、何も書かずに `false` を返す |
| `list(prefix)` | フォルダ `prefix` の下にあるすべてのファイルを `{ path, bytes }[]` の形で返す |
| `remove(path)` | ファイルを削除する。ファイルがなければ何もしない |

`expected` は、2 つのデプロイを同時に実行したときに、互いの結果を上書きしないための条件です。

- ETag のとき: ファイルの ETag が同じ場合だけ書きます。
- `null` のとき: ファイルがない場合だけ書きます。
- 渡されないとき: いつも書きます。

ETag の比較と書き込みは、ストレージの条件付き書き込みの機能を使って、1 回の操作で行ってください。先に ETag を読み、あとから書く方法では、その間に別のデプロイが書いた内容を上書きすることがあります。
