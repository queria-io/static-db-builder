---
description: スクリプトからのビルド、読み取り回数・データ量の計測と比較、インデックスファイル検査の API リファレンス。
sidebar:
  order: 8
---

# ビルドと検査の API

別スクリプトの一部としてビルドを組み込む場合や独自の検証を書く場合に使う Node.js 向け API です。通常の運用では `sdb build`、[`check`](../guides/check.md)、[`sdb benchmark`](../guides/benchmark.md) を利用してください。

## スクリプトからビルドする

`buildProject()` は `sdb build` と同じビルド処理を実行します。

```ts
// build.ts
import { buildProject } from "static-db-builder/build"
import config from "./sdb.config.ts"

const { count, bytes, output } = await buildProject(config)
console.log(`${count} files, ${bytes} bytes, ${output}`)
```

- 設定内の相対パスはスクリプトを実行したカレントディレクトリ基準で解決されます。
- `buildProject(config, { update: true })` は `sdb build --update` と同じ動作です。
- ビルドまたは `check` に失敗すると例外をスローし、前回のインデックスを残します。
- アップロードは行いません（公開には `sdb deploy` を使用）。
- [コードで列を宣言する](internals.md#コードで列を宣言する)設定では代わりに [`build()`](internals.md#sdb-build-と-build) を使います。

返り値の主な項目:

| 項目 | 説明 |
|---|---|
| `count`、`bytes` | manifest を含む総ファイル数と合計バイト数 |
| `output` | 生成された TypeScript ファイルのパス |
| `limits` | 適用されたファイル数・ファイルサイズの上限 |
| `fileBudget` | ファイル枠の使用内訳。[ファイル枠を確認する](internals.md#ファイル枠を確認する)を参照 |
| `engines` | エンジンごとのファイル情報 |
| `passes` | ビルド中に計測された値（`files`、`maxFile`、`seconds` など） |

## 読み取りを数えて比較する

`static-db-builder/check` を使うと、2 つのインデックスで同じクエリを実行して読み取り回数や読み取りデータ量が増悪していないかを検証できます。

- `waves()` はクエリを実行し、読み取り回数と往復回数（`stages`）を計測します。
- `check()` は 2 つのインデックスの計測結果を比較し、結果の不一致や悪化があれば例外をスローします。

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

- すべてのファイル読み取りを `fetchFile` 経由にしてください（経由しない読み取りは計測対象外）。
- 同時に開始された読み取りは 1 往復（`stages`）として数えるため、ディスクやネットワーク速度に左右されません。
- この例では manifest の読み取り回数も含まれます。
- 読み取りデータ量（バイト数）は `waves()` では数えないため `onRead` で合算します。

`createClient` を使わず独自のリーダーを計測する場合は、行ローダー、任意の範囲読み取り関数、ステージごとの読み取り回数を記録する配列を渡せます。

```ts
function waves<T>(
  run: (
    read: <V>(path: string) => Promise<V[]>,      // 同一パスをキャッシュして 1 回だけ読む
    uncached: <V>(path: string) => Promise<V[]>,  // 毎回読む
    fetchFile: <V>(task: () => Promise<V>) => Promise<V>,
  ) => Promise<T>,
  load: <V>(path: string, stage: number) => Promise<V[]>,
  range?: (path: string, offset: number, length: number) => Promise<ArrayBuffer>,
  trace?: number[],
): Promise<{ answer: T; stages: number; reads: number }>
```

### `Sample` と比較関数

`Sample` は 1 クエリ分の計測結果を表します。

| 項目 | 説明 |
|---|---|
| `answer` | クエリ結果を表す文字列（空文字不可） |
| `stages`、`reads`、`bytes` | 往復回数、読み取り回数、読み取りデータ量（バイト数） |
| `weight` | クエリの重み（相対頻度）。`check()` と `checkReads()` で使用（既定値: `1`） |
| `byStage` | 往復ごとの読み取り回数（上級者・エンジン開発向け、`checkPrefix()` のみで使用） |

旧インデックスと新インデックスの結果配列を同じ順序で渡します。結果が 1 件でも異なる場合、または以下の条件を満たさない場合に例外をスローします。

| 関数 | 条件 |
|---|---|
| `check(before, after, growth)` | 全クエリで往復回数が増えず、`weight` で重み付けした読み取り回数と読み取りデータ量の合計増加率が `growth`（既定値 `0.05`、5%）以内 |
| `checkReads(before, after, sentinels, growth)` | *上級者・エンジン開発向け。* 全体および `sentinels` で指定したインデックス番号の検索それぞれで `check()` の条件を満たし、どのクエリも読み取り回数が 2 倍を超えない |
| `checkExact(before, after)` | *上級者・エンジン開発向け。* 読み取りデータ量・読み取り回数・往復回数の合計と 95 パーセンタイルが増えない |
| `checkPrefix(before, after)` | *上級者・エンジン開発向け。* 読み取りデータ量と往復回数の合計と 95 パーセンタイルが増えない。読み取り回数の増加は並列実行かつ読み取りデータ量が減る場合のみ許容 |

## インデックスのファイルを検査する

`static-db-builder/audit` はインデックスフォルダ内のファイル数、サイズ、出力の決定性を検証します。

```ts
import { readFileSync } from "node:fs"
import { compare, enforce, scan } from "static-db-builder/audit"

const folder = "./public/sdb"
const found = scan(folder, "manifest.json", () => null)

// 同一データの 2 回のビルド結果が異なれば例外をスロー
compare(found.inventory, scan("./second/sdb", "manifest.json", () => null).inventory)

// 上限超過で例外をスロー
const { files, bytes, maxFile } = found.finish(readFileSync(folder + "/manifest.json", "utf8"))
enforce({ files, maxFile }, { maxFiles: 20_000, maxFile: 25 * 1024 ** 2 })
```

| 関数 | 説明 |
|---|---|
| `scan(folder, manifest, inspect, expected)` | `manifest` 以外の全ファイルをハッシュ化し、パスと SHA-256 の `Map`（`inventory`）を返す。`finish(text)` に manifest の内容を渡すと `{ files, bytes, maxFile, maxSkew, parts }` を返す |
| `enforce({ files, maxFile }, limits)` | ファイル数または最大ファイルサイズが `limits`（型 `Limits`）を超えている場合に例外をスロー |
| `compare(a, b)` | 2 つの `inventory` でファイル構成または内容が異なれば例外をスロー |

- `inspect(name, data)` は各ファイルを検査し、集計グループ名または `null`（`parts` からは除外されるが `files`・`bytes`・`maxFile` には含まれる）を返します。
- `maxSkew`（*上級者・エンジン開発向け*）は各グループ内で最大ファイルサイズが平均の何倍かを示し、複数グループがある場合は最大値を返します。
- `finish()` を呼ぶと `inventory` に manifest も追加されるため、`compare()` は両方とも `finish()` 前または両方とも `finish()` 後に実行してください。
- 省略可能な `expected` にパスごとの期待バイト数を指定すると、`inspect` を通さずにサイズと存在を直接検証します。
