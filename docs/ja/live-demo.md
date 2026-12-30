---
description: データベースサーバーを使わずに、青空文庫の約 1 万 8,000 作品を題名で検索するデモ。
sidebar:
  order: 2
---

# デモ

[青空文庫](https://www.aozora.gr.jp/)の作品を20件ずつ閲覧できます。分類を選ぶか、題名の一部を2文字以上入力して絞り込んでください。検索例は「走れメロス」「注文の多い」です。

<iframe src="/demo/?lang=ja" title="作品を検索する" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

一覧では、分類とページ番号をキーにして、表示するページを含むインデックスファイルを取得します。題名で検索すると、一致した作品をまとめて取得し、ブラウザでページに分けます。検索欄の下に、読み込んだファイル数とデータ量が表示されます。

データは青空文庫の作品一覧（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)）を加工したものです。[英語版のデモ](https://sdb.staticdatabase.org/live-demo/)では MoMA の所蔵作品 16 万件を検索できます。

[単体ページで開く](https://sdb.staticdatabase.org/demo/?lang=ja) / [ソースコードを見る](https://github.com/udus122/static-db-builder/tree/main/site/demo)
