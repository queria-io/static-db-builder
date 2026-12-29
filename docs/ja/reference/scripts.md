---
description: スクリプトからインデックスをビルドし、読み取りを数えて比較し、インデックスのファイルを検査する。
sidebar:
  order: 7
---

# ビルドと検査の API

ほかのスクリプトの中でビルドするときや、自分で検査を書くときに使う関数です。Node.js で実行します。普通は、`sdb build`、[`check`](../guides/check.md)、[`sdb benchmark`](../guides/benchmark.md) を使ってください。

## スクリプトからビルドする

`buildProject()` は、`sdb build` と同じ処理をします。

```ts
// build.ts
import { buildProject } from "static-db-builder/build"
import config from "./sdb.config.ts"

const { count, bytes, output } = await buildProject(config)
console.log(`${count} files, ${bytes} bytes, ${output}`)
```

- 設定に書いた相対パスは、スクリプトを実行したフォルダを起点にします。
- `buildProject(config, { update: true })` は、`sdb build --update` と同じです。
- ビルドか `check` が失敗すると、例外を投げます。前のインデックスは残ります。
- アップロードはしません。アップロードには `sdb deploy` を使います。
- 列をコードで宣言した設定では、代わりに [`build()`](internals.md#sdb-build-と-build) を使います。

返り値の主な項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `count`、`bytes` | manifest を含むファイルの数と合計のサイズ |
| `output` | 生成した TypeScript のファイルのパス |
| `limits` | ファイルの数とサイズの上限 |
| `fileBudget` | 使ったファイルの数の内訳。[ファイル枠を確認する](internals.md#ファイル枠を確認する)を参照 |
| `engines` | エンジンごとの、ファイルの情報 |
| `passes` | ビルドで測った値。`files`、`maxFile`（最大のファイルのサイズ）、`seconds` など |

## 読み取りを数えて比較する

2 つのインデックスで同じ検索を実行し、新しいインデックスの読み取りが増えていないかを確認できます。`static-db-builder/check` の関数を使います。

- `waves()` は検索を実行し、読んだ回数と往復の回数を数えます。
- `check()` は 2 つのインデックスの結果を比較し、新しいほうが悪ければ例外を投げます。

```ts
import { readFile } from "node:fs/promises"
import { check, waves, type Sample } from "static-db-builder/check"
import { createClient } from "static-db-builder/client"
import { search } from "./src/sdb.generated.ts"

async function measure(folder: string, id: number): Promise<Sample> {
  let bytes = 0
  const { answer, stages, reads } = await waves(
    async (_read, _uncached, fetchFile) => {
      const db = await createClient(search, {
        files: (path) =>
          fetchFile(async () => new Uint8Array(await readFile(`${folder}/${path}`)).buffer),
        onRead: (_path, size) => (bytes += size),
      })
      return JSON.stringify(await db.items.byId(id))
    },
    async () => [],
  )
  return { answer, stages, reads, bytes }
}

const before = [await measure("./previous", 1), await measure("./previous", 2)]
const after = [await measure("./public", 1), await measure("./public", 2)]
check(before, after)
```

- ファイルを読むときは、必ず `fetchFile` を通します。通さない読み取りは、数に入りません。
- 同時に始まった読み取りは、1 往復と数えます。この回数（`stages`）は、ディスクや通信の速度では変わりません。
- この例では、manifest を読む回数も入ります。
- 読んだバイト数は `waves()` では数えないので、`onRead` で合計します。

`createClient` を使わずに、自分で書いたコードの読み取りを数えることもできます。`waves()` の 2 つ目の引数に、パスを受け取って行を返す関数を渡します。1 つ目の引数の関数は、それを `read` と `uncached` として受け取ります。`read` は同じパスを 1 回だけ読み、`uncached` は毎回読みます。省略できる引数が 2 つあります。3 つ目はファイルの一部を読む関数、4 つ目は往復ごとの読み取りの回数を入れる配列です。

`Sample` は、1 回の検索の結果です。

| 項目 | 内容 |
|---|---|
| `answer` | 結果を表す文字列。空にはできない |
| `stages`、`reads`、`bytes` | 往復の回数、読み取りの回数、読んだバイト数 |
| `weight` | その検索が、ほかの検索に比べて何倍使われるか。`check()` と `checkReads()` が使う。既定値は 1 |
| `byStage` | 往復ごとの読み取りの回数。`checkPrefix()` だけが使う |

次の関数で比較できます。前のインデックスの結果と新しいインデックスの結果を、同じ順番で渡します。検索結果が 1 つでも違うときと、次の条件を満たさないときは、例外を投げます。

| 関数 | 条件 |
|---|---|
| `check(before, after, growth)` | 往復の回数が、どの検索でも増えない。読み取りの回数とバイト数の合計（`weight` を掛けた値）が、`growth` を超えて増えない。`growth` の既定値は `0.05`（5%） |
| `checkReads(before, after, sentinels, growth)` | `check()` の条件を、全体の合計と、`sentinels` に番号を書いた検索のそれぞれで満たす。読み取りの回数が、どの検索でも 2 倍を超えない |
| `checkExact(before, after)` | バイト数、読み取りの回数、往復の回数の合計と 95 パーセンタイルが増えない |
| `checkPrefix(before, after)` | バイト数と往復の回数の合計と 95 パーセンタイルが増えない。読み取りの回数が増えてよいのは、並行して読み、その検索のバイト数が減る場合だけ |

## インデックスのファイルを検査する

`static-db-builder/audit` の関数を使うと、インデックスのフォルダにあるファイルの数、サイズ、内容を確認できます。

```ts
import { readFileSync } from "node:fs"
import { compare, enforce, scan } from "static-db-builder/audit"

const folder = "./public/sdb"
const found = scan(folder, "manifest.json", () => null)

// 同じデータの 2 回のビルドが違うときに例外を投げる
compare(found.inventory, scan("./second/sdb", "manifest.json", () => null).inventory)

// インデックスが上限を超えているときに例外を投げる
const { files, bytes, maxFile } = found.finish(readFileSync(folder + "/manifest.json", "utf8"))
enforce({ files, maxFile }, { maxFiles: 20_000, maxFile: 25 * 1024 ** 2 })
```

| 関数 | 内容 |
|---|---|
| `scan(folder, manifest, inspect, expected)` | フォルダの中の、manifest 以外のすべてのファイルを読む。返り値の `inventory` は、パスと SHA-256 の `Map`。`finish(text)` に manifest の内容を渡すと、`files`、`bytes`、`maxFile`、`maxSkew`、`parts` を返す |
| `enforce({ files, maxFile }, limits)` | ファイルの数か最大のファイルが `limits` を超えていれば、例外を投げる。`limits` の型は `Limits` |
| `compare(a, b)` | 2 つの `inventory` のファイルと内容が同じでなければ、例外を投げる |

- `inspect(name, data)` には、ファイルを 1 つずつ確認する関数を渡します。問題があるファイルでは例外を投げてください。グループの名前を返すと、`parts` でグループごとのサイズと数を確認できます。`null` を返したファイルは、`parts` に入りません。`files`、`bytes`、`maxFile` には入ります。
- `maxSkew` は、グループの中で最大のファイルが、平均の何倍かを表します。グループが複数あるときは、いちばん大きい値です。
- `finish()` を呼ぶと、`inventory` に manifest も入ります。`compare()` は、2 つとも `finish()` を呼ぶ前か、2 つとも呼んだ後に使ってください。
- `expected` には、ファイルのパスごとのサイズをバイト数で書きます。ファイルがないときと、サイズが違うときは、例外を投げます。ここに書いたファイルは `inspect` に渡しません。省略できます。

## 部分一致検索の差分更新

ローカルの Parquet 表の変更が少ない場合に、試験提供の Node.js API `buildIncrementalContains` を使えます。アプリと一緒に配布する方式です。初版を手元に残し、毎回、最新の表を全行渡します。

```ts
import { buildIncrementalContains } from "static-db-builder/incremental"

const result = await buildIncrementalContains({
  base: "./first.parquet",
  current: "./latest.parquet",
  directory: "./catalog",
  key: "id",
  column: "title",
})
console.log(result.added, result.updated, result.deleted, result.bytes)
```

初回は両方に同じファイルを指定できます。専用フォルダを使い、同時に複数のビルドを走らせないでください。両方の表で列名、列順、型をそろえます。キーは重複も NULL もない VARCHAR、INTEGER、BIGINT のいずれかで、検索列は VARCHAR です。最新版から消えたキーは削除として扱います。どの列を変更しても行全体を置き換えます。キーの変更は削除と追加に数えます。

`catalog/public` の中身を `/catalog/` で配信します。生成した TypeScript をアプリに組み込みます。型検査では `allowImportingTsExtensions` を有効にします。

```ts
import { openSearch } from "./catalog/search.ts"

const find = await openSearch("/catalog/")
const rows = await find("map")
```

`contains` の標準設定と同じく、大文字と小文字を区別し、2 文字以上で検索します。返るのは一致した全行で、順序は決まりません。並べ替えと件数の制限は検索後に行います。次の検索でも同じ関数を使えます。

毎回両方の表を走査します。初版の索引を再利用し、追加と変更を初版から累積して 1 つの索引にします。クライアントは初版から除外するキーも読みます。ファイルが欠けると検索に失敗することがあります。古い検索結果には戻りません。件数は初版との差で、`output` は生成した入口のパス、`bytes` は新しく作った索引の出力量です。同じ入力の再実行ではファイルを再利用します。

参照するフォルダを先に配置してからアプリを切り替えます。ビルド用フォルダ全体を公開しないでください。削除した行も古いファイルからは読めます。データ自体を消すには、最新版を初版にして別のフォルダで作り直し、旧版のコピーとキャッシュを消します。差分が大きくなったときも初版を作り直してください。古いアプリを動かす期間は参照先のファイルを残します。この関数はデプロイや旧版削除を行いません。

生成したコードは `static-db-builder/engine/parquet/client` の `combineContains(key, original, changes, removed)` を使います。2 つの検索関数は一致する全行を返します。省略可能な `removed` は検索語に関係なく、初版から置換・削除した全行のキーを持つ行を返します。同じクライアントで結果を共有します。削除だけなら `changes` に `undefined` を渡します。
