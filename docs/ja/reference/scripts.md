---
description: スクリプトからインデックスをビルドし、読み取りを数えて比較し、インデックスのファイルを検査する。
sidebar:
  order: 7
---

# スクリプトからビルドと検査をする

多くの場合は、`sdb build`、[`check`](../guide/check.md)、[`sdb benchmark`](../guide/benchmark.md) で足ります。このページの関数は、ほかのスクリプトの中でビルドするときや、独自の検査を書くときに使います。アプリではなく Node.js で実行します。

## スクリプトからビルドする

`buildProject()` は、`sdb build` と同じ処理をします。

```ts
// build.ts
import { buildProject } from "static-db-builder/build"
import config from "./sdb.config.ts"

const { count, bytes, output } = await buildProject(config)
console.log(`${count} files, ${bytes} bytes, ${output}`)
```

- 設定に書いたパスは、設定ファイルの場所ではなく、プロセスのカレントディレクトリから始まります。
- `buildProject(config, { update: true })` は、`sdb build --update` と同じです。
- ビルドか `check` が失敗すると、例外を投げて前回のインデックスを残します。
- アップロードはしません。アップロードには `sdb deploy` を使います。
- 列名を文字列で書いた設定を受け取ります。列をコードで宣言する場合は、[`build()`](internals.md#sdb-build-と-build) を使います。

返り値の主な項目は次のとおりです。

| 項目 | 内容 |
|---|---|
| `count`、`bytes` | manifest を含むファイルの数と合計のサイズ |
| `output` | 生成した TypeScript のファイルのパス |
| `limits` | 適用した上限 |
| `fileBudget` | ファイル数の配分。[ファイル枠を確認する](internals.md#ファイル枠を確認する)を参照 |
| `engines` | 各エンジンがファイルについて報告した情報。エンジンの名前ごとに入る |
| `passes` | ビルドの計測値。`files`、`maxFile`（最大のファイルのサイズ）、`seconds` など |

## 読み取りを数えて比較する

`static-db-builder/check` には、`check` と `sdb benchmark` が使っている関数が入っています。`waves()` は検索を実行し、読み取りの回数と往復の回数を数えます。`check()` は 2 組の計測値を比較し、後のほうが悪ければ例外を投げます。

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

すべての読み取りを、`waves()` に渡す関数の 3 つ目の引数 `fetchFile` に通してください。同時に始まった読み取りは、終わる順番に関係なく 1 段と数えます。そのため `stages` は往復の回数になり、ディスクや通信の速度では変わりません。この例の回数には、manifest の読み取りも入ります。`waves()` はバイト数を数えません。

関数の 1 つ目と 2 つ目の引数は、`waves()` の 2 つ目の引数に渡した関数を使い、パスを指定して行を読みます。クライアントではなく、自分で書いた読み手を計測するときに使います。`read` は同じパスを 1 回だけ読み、`uncached` は毎回読みます。`waves()` の 3 つ目の引数には、どちらからも使える、ファイルの一部を読む関数を渡せます。4 つ目の引数に配列を渡すと、段ごとの読み取りの回数が入ります。

`Sample` は、クエリ 1 件の計測値です。

| 項目 | 内容 |
|---|---|
| `answer` | 結果を表す文字列。空にはできない |
| `stages`、`reads`、`bytes` | 往復の回数、読み取りの回数、読んだバイト数 |
| `weight` | ほかのクエリと比較した頻度。`check()` と `checkReads()` が使う。既定値は 1 |
| `byStage` | 段ごとの読み取りの回数。`checkPrefix()` だけが使う |

次の関数は、前回のインデックスの計測値と今回のインデックスの計測値を同じ順番で受け取り、条件を満たさなければ例外を投げます。どの関数も、答えが同じであることを確認します。

| 関数 | 通る条件 |
|---|---|
| `check(before, after, growth)` | どのクエリでも往復が増えず、`weight` を掛けた読み取りの回数とバイト数の合計が、それぞれ `growth` を超えて増えない。既定値は `0.05`（5%） |
| `checkReads(before, after, sentinels, growth)` | `check()` が、すべてのクエリをまとめた場合と、`sentinels` に番号を書いたクエリ 1 件ずつの場合の両方で通る。どのクエリでも、読み取りの回数が 2 倍を超えない |
| `checkExact(before, after)` | バイト数、読み取りの回数、往復の回数の合計と 95 パーセンタイルが増えない |
| `checkPrefix(before, after)` | バイト数と往復の回数の合計と 95 パーセンタイルが増えない。読み取りの回数が増えてよいのは、並行して読み、そのクエリのバイト数が減る場合だけ |

## インデックスのファイルを検査する

`static-db-builder/audit` は、検索をせずにインデックスのフォルダを検査します。ビルドも、デプロイ先の上限を確認するときに同じ関数を使います。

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
| `scan(folder, manifest, inspect, expected)` | フォルダの中の、manifest 以外のすべてのファイルを読む。返り値の `inventory` は、パスをキー、SHA-256 を値とする `Map`。`finish(text)` は manifest を追加して、`files`、`bytes`、`maxFile`、`maxSkew`、`parts` を返す |
| `enforce({ files, maxFile }, limits)` | ファイルの数か最大のファイルが `limits` を超えていれば、例外を投げる。`limits` の型は `Limits` |
| `compare(a, b)` | 2 つの `inventory` のファイルと内容が同じでなければ、例外を投げる |

- `inspect(name, data)` は、ファイルごとに呼ばれます。受け付けないファイルでは例外を投げます。グループの名前を返すと、そのグループのファイルのサイズと数が `parts` に入ります。`null` を返したファイルは `parts` に入りません。`maxSkew` は、グループの最大のファイルを平均のサイズで割った値のうち、最も大きいものです。
- `finish()` は `inventory` にも manifest を追加します。先に `compare()` を呼ぶか、両方で `finish()` を呼んでください。
- `expected` は省略できます。ファイルのパスごとに、サイズをバイト数で書きます。ここに書いたファイルは `inspect` に渡しません。ファイルがない場合と、サイズが違う場合は、`scan()` が例外を投げます。
