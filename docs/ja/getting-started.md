---
description: 空のディレクトリから美術館の作品検索ページを作成し、静的サイトとして公開するまでの手順。
sidebar:
  order: 3
---

# はじめに

このチュートリアルでは、ニューヨーク近代美術館（MoMA）の所蔵作品 6 件を使って検索ページを作成します。Node.js 22.18 以降を用意してください。

![完成したページ。検索欄に LAMP と入力し、該当する 3 つの作品と作者が表示されている](../getting-started.png)

## 1. プロジェクトの作成

```sh
npx static-db-builder init art-search
cd art-search
npm install
npm run dev
```

ターミナルに表示された URL（通常は `http://localhost:5173`）をブラウザで開き、`LAMP` と入力すると 3 件の作品が表示されます。部門メニューで **Painting & Sculpture** を選ぶと 1 件に絞り込まれます。

## 2. 検索インデックスの設定

生成されたプロジェクトには次のファイルが含まれます。

| ファイル | 役割 |
|---|---|
| `artworks.csv` | サンプルデータ（作品 6 件） |
| `sdb.config.ts` | データソースと検索インデックスの設定 |
| `src/search.ts` | クライアントの初期化とクエリ呼び出し |
| `index.html`、`src/main.ts` | 検索欄・部門メニュー・結果一覧の UI |

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact } from "static-db-builder/engine/parquet"

export default {
  source: csv("./artworks.csv"),
  indexes: {
    artworks: {
      byId: exact("id"),
      search: contains("title", { filterBy: "department" }),
    },
  },
}
```

`indexes` にはテーブルごとに検索方法を定義します。この例では、CSV ファイル名に由来する `artworks` テーブルに 2 つのインデックスを定義しています。

- `byId`: `id` の完全一致検索
- `search`: `title` の部分一致検索（大文字・小文字および全角・半角を区別しない）。`filterBy: "department"` を指定しているため、部門による絞り込みも可能

`byId` と `search` は生成されるクライアントのメソッド名になり、自由に付けられます。

`src/search.ts` ではクライアントを作成し、`db.artworks.search` を呼び出します。`contains` は 2 文字以上の入力が必要なため、1 文字以下のときはクエリを実行せず空配列を返します。

```ts
// src/search.ts
import { createClient } from "static-db-builder/client"
import { search } from "./sdb.generated.ts"

const db = await createClient(search)

export const find = async (text: string, department: string) =>
  text.length < 2 ? [] : db.artworks.search(text, { limit: 20, ...(department && { where: { department } }) })
```

## 3. データの更新

`artworks.csv` の末尾に 1 行追加します。

```csv
1,Paper Lamp,Your Name,Architecture & Design
```

開発サーバーを起動したまま、別のターミナルで `art-search` ディレクトリに移動してインデックスを再ビルドします。ページを再読み込みして `lamp` を検索すると、追加した作品が表示されます。

```sh
npx sdb build
```

自分の CSV を使う場合は、プロジェクト内に CSV を配置して `sdb.config.ts` の `source`・テーブル名・列名を書き換え、あわせて `src/search.ts`・`src/main.ts`・`index.html` の参照名も調整してください。

`select` を省略すると CSV の全列がインデックスに含まれ、公開後は誰でもダウンロードできます。公開する列を限定したい場合は、`select: { artworks: ["id", "title", "artist", "department"] }` のように許可する列だけを指定してください。

`npx sdb build` を実行すると次のファイルが生成されます（`npm run dev` や `npm run build` でも自動で実行されます）。

- `public/sdb/`: 生成されたインデックスファイル。サイトと一緒に公開します。
- `src/sdb.generated.ts`: アプリから検索を呼び出すための型付き定義。Git にコミットします。
- `.sdb/`: ビルド用の元データキャッシュ。Git には含めず、公開もしないでください。

## 4. 公開する

```sh
npm run build
```

ページとインデックスが `dist/` に出力されます。このディレクトリを GitHub Pages や Cloudflare などの静的ホスティングにデプロイしてください。サブパス配下（`https://<ユーザー名>.github.io/<リポジトリ名>/` など）で公開する設定は、[サブパス配下での公開](guides/deploy.md#サブパス配下での公開)を参照してください。

データを更新するときは、CSV を編集して `npm run build` を再実行し、`dist/` を再デプロイします。

既存のアプリへの組み込みや、React・Cloudflare Workers・Node.js・AWS Lambda・Cloud Run での利用方法は、[アプリへの組み込み](guides/apps.md)を参照してください。

## 関連ドキュメント

- [エンジンの比較](guides/engines.md): 用途に合う検索関数とエンジンを選ぶ
- [文字列検索、条件検索、SQL](guides/tables.md): 前方一致・部分一致・条件検索・SQL を使う
- [オートコンプリート](guides/tables.md#オートコンプリート): 入力途中に候補を表示する
- [検索結果のテスト](guides/check.md): 検索結果の回帰でビルドを失敗させる
- [GitHub Actions での定期更新](guides/schedule.md): データの定期ビルドとデプロイを自動化する
- [トラブルシューティング](guides/troubleshooting.md): ビルド時・実行時のエラーを解決する

---

サンプルデータの出典: ニューヨーク近代美術館（MoMA）[所蔵作品データ](https://github.com/MuseumofModernArt/collection)（[CC0](https://creativecommons.org/publicdomain/zero/1.0/deed.ja)、[DOI](https://doi.org/10.5281/zenodo.25529495)）
