---
description: 設定・元データ・エンジン・置き場所のプラグインを作る。
sidebar:
  order: 6
---

# プラグインを作る

SDB の部品は、元データを読む source、索引を作って読む engine、索引を置く host の 3 種類です。ほかに、設定の一部を決めるプラグインがあります。どれも決まった形のオブジェクトなので、自分で作れます。

## 設定を決めるプラグイン

`plugins` に入れるプラグインは、`name` と、設定の一部を返す `config()` を持つオブジェクトです。型は `static-db-builder/config` の `ConfigPlugin` です。`config()` は、`sdb.config.ts` に書かれた設定を受け取ります。

- `sdb.config.ts` に書いた設定は、プラグインの設定より優先されます。
- 2 つのプラグインが同じ設定を返したときは、エラーになります。
- `indexes`、`queries`、`select`、`tables` では、この 2 つの規則を中の項目ごとに当てはめます。たとえば、2 つのプラグインが `indexes` に別々の表の検索を加えられます。
- 元データを調べて `indexes` を決める場合は、`indexes` に関数を書きます。`sdb versions list` と `sdb versions deploy` はこの関数を呼ばないので、元データがなくても前のバージョンに戻せます。

## 元データを読むプラグイン

別の形式の元データを読む場合は `static-db-builder/build` の `SourcePlugin` を実装します。`snapshot` はビルドごとに1 回呼ばれ、同じ接続で参照できる版固定済みの論理表を返します。削除や列名変更の適用は入力側の責務です。SQL を返すため信頼できるプラグインだけを使ってください。

## エンジンのプラグイン

`exact()` や `query()` は、Parquet のエンジンの関数です。エンジンは、索引のファイルを作り、アプリから読むプラグインです。ファイルの形式、分け方、読み方、検索の設定はエンジンが決めます。SDB は元データの列の型を決め、エンジンが作ったファイルの数と容量を検査し、アプリ用のコードを生成します。

別の形式で保存するエンジンは、`static-db-builder/plugin` の `EnginePlugin` に合わせて作ります。設定に書く関数は、`plugin` とプラグイン独自の設定を持つオブジェクトを返します。

| 関数 | 内容 |
|---|---|
| `validate(settings)` | 元データを読む前に、設定の誤りを調べる。省略できる |
| `compile(input)` | 表の列と設定から、ビルドで使う索引の宣言と、生成するコードを返す |

- 索引の宣言は、`engine`、ファイルを書く `write`、アプリで検索の関数を返す `bind` を持つオブジェクトです。型は `SeparateIndex` です。`engine` には `separate("名前")` の返り値を指定します。
- ファイルの形式を変えて以前の索引を読めなくする場合は、`separate("名前", 2)` のように番号を上げます。番号の違う索引をアプリが開くと、エラーになります。
- 生成するコードで使う関数は、`input.use("モジュール", "関数名")` で読み込みます。返り値が、コードに書く名前です。別のプラグインが同じ名前の関数を読み込む場合は、SDB が `exact2` のような別名を付けます。
- `write` には、1 ファイルの大きさ、1 回の読取量、残りのファイル数の上限、範囲を指定して読める置き場所かどうかを `limits` で渡します。Parquet の表は最後に書き、残ったファイル数の範囲で分割数を決めます。合計が置き場所の上限を超えると、ビルドを止めます。
- `bind` には、ファイル全体を読む `files(path)` を渡します。アプリが `createClient` に `range` を渡した場合は、ファイルの一部を読む `range(path, offset, length)` も渡します。どちらで読んだ量も `onRead` と検索の検査で数えます。
- 設定に書く関数の返り値に `code: callOf("モジュール", "関数名", 引数)` を加えると、`sdb benchmark` が `sdb.config.ts` に書くコードを表示できます。`callOf` は `static-db-builder/plugin` から読み込みます。`code` がない場合は、ベンチマークのファイルから写すように表示します。
- 設定で列名を補完できるようにするには、検索の関数を `<K extends string>` とし、列名の引数を `NoInfer<K>`、返り値を `SearchSetting<K>` にします。
- `check` の検索は Node.js で実行します。ブラウザ用のライブラリを使うエンジンは、`baseURL` が渡されないときに Node.js で動かす方法も用意してください。
- ファイルは 索引のフォルダの中の `<engine の名前>/<表>/` に置きます。`manifest.json` の `engines` には、engine の名前ごとに形式の番号とプラグインが書いた情報を記録します。
- 複数の表のファイルをまとめて配置する場合は、`Engine` と `EngineBuilder` を実装します。Parquet のエンジンはこの方法で作っています。

1 つの表に、別のエンジンの検索を並べて書けます。

```ts
indexes: { articles: { byId: exact("id"), search: pagefind({ /* … */ }) } }
```

## 置き場所のプラグイン

ほかの置き場所を使う場合は、`HostPlugin` 型のオブジェクトを `host` に書きます。型は `static-db-builder/config` から読み込めます。

| 項目 | 内容 |
|---|---|
| `delivery`、`maxFiles`、`maxFile`、`range`、`latencyMs` | 必須。[上限](hosts.md#上限)を参照 |
| `reserveFiles` | `maxFiles` のうち、ほかのファイルのために残す数。省略できる |
| `directory` | ビルドが索引を書く手元のフォルダ。省略できる。既定は `./public/sdb`、`delivery` が `"versioned"` のときは `./.sdb/build/data` |
| `storage()` | 置き場所のファイルの読み書き、一覧の取得、削除をする関数を返す。`sdb deploy` と `sdb versions` に必要。ない場合、SDB はファイルを作るだけになる |
