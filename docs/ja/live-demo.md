---
description: データベースサーバーを使わずに、青空文庫の約 1 万 8,000 作品を題名で検索するデモ。
sidebar:
  order: 2
---

# デモ

[青空文庫](https://www.aozora.gr.jp/)で公開されている約 1 万 8,000 作品を題名で検索できます。`走れメロス` や `注文の多い` のように 2 文字以上入力してみてください。

<iframe src="/demo/?lang=ja" title="作品を検索する" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

インデックス全体は約 190 ファイル（合計 3.9 MB）ありますが、クエリごとに取得するのはその一部だけです。読み込んだファイル数と読み取りデータ量は検索欄の下に表示されます。

データは青空文庫の作品一覧（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)）を加工したものです。[英語版のデモ](https://sdb.staticdatabase.org/live-demo/)では MoMA の所蔵作品 16 万件を検索できます。

[単体ページで開く](https://sdb.staticdatabase.org/demo/?lang=ja) / [ソースコードを見る](https://github.com/udus122/static-db-builder/tree/main/site/demo)
