---
description: アプリで索引を開く createClient と、ファイルの読み方。
sidebar:
  order: 3
---

# アプリから読む

アプリは `static-db-builder/client` の `createClient` に、`sdb build` が生成した `search` と、ファイルの読み方を渡します。`static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルに DuckDB は入りません。アプリは `sdb.config.ts` も読み込みません。

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })
await db.items.byId("001")
```

## 渡すもの

| 項目 | 内容 |
|---|---|
| `files(path)` | 置き場所の相対パスを受け取り、ファイルの中身を `ArrayBuffer` で返す関数。ファイルがなければ `null` を返し、通信に失敗したら例外を投げる |
| `range(path, offset, length)` | ファイルの一部を返す関数。範囲を指定して読める置き場所で渡すと、ファイル全体ではなく必要な範囲だけを読む |
| `baseURL` | Pagefind の検索で、Pagefind のコードを読む URL。ブラウザで `pagefind()` の検索を使うときに渡す |
| `onRead(path, bytes)` | ファイルを読むたびに、パスと読んだバイト数を受け取る関数。読取量を数えるときに使う |
| `manifest` | 先に読んでおいた manifest。渡すと最初の読み込みが 1 回減る。アプリと一緒にデプロイする索引（`versioned` を付けない `local()` と `workersAssets()`）だけで使える。`sdb deploy` を使う置き場所で渡すとエラーになる |

## HTTP で読む

`httpFiles(url)` と `httpRange(url)` は、`url` の後ろにパスをつないで `fetch` で読む関数を返します。2 つ目の引数に `fetch` の代わりの関数を渡せます。

```ts
import { createClient, httpFiles, httpRange } from "static-db-builder/client"

const url = "https://data.example.com/"
const db = await createClient(search, { files: httpFiles(url), range: httpRange(url) })
```

- GitHub Pages のように `/<リポジトリ名>/` で公開する場合は、`httpFiles("/<リポジトリ名>/")` にします。
- Cloudflare Workers の静的アセットから読む場合は、`files` を `httpFiles("https://assets.local/", (url) => env.ASSETS.fetch(url))` にします。

## Cloudflare Workers で R2 から読む

R2 のバケットを Worker に `BUCKET` としてつなぐと、バケットを公開せずに読めます。

```ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated"

const db = await createClient(search, {
  files: async (path) => (await env.BUCKET.get(path))?.arrayBuffer() ?? null,
  range: async (path, offset, length) => {
    const object = await env.BUCKET.get(path, { range: { offset, length } })
    if (!object) throw Error("missing " + path)
    return object.arrayBuffer()
  },
})
```

## 読むバージョン

クライアントは、作ったときに使用中だったバージョンを読み続けます。新しいバージョンを読むには、クライアントを作り直します。アプリは、自分と同じ検索の設定と列の型で作られたバージョンだけを読みます。詳しくは[検索や列を変えたとき](../guide/deploy.md#検索や列を変えたとき)を参照してください。
