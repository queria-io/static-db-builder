# <img src="https://raw.githubusercontent.com/queria-io/static-db-builder/main/docs/sdb.svg" alt="" width="36" height="36"> SDB — Static Database Builder

CSV、Parquet、DuckDB や FDL の表から検索用の索引を作り、同じ宣言からアプリの読み手を組み立てるライブラリです。CSV と Parquet だけなら FDL は不要です。ビルドと読み取りで分割規則を共有します。

```sh
npm install static-db-builder
```

ビルドに使う DuckDB も一緒に入ります。`static-db-builder/client` は DuckDB を読み込まないので、アプリのバンドルには含まれません。

SDB の[用語](docs/design.md#用語)と考え方、本体とプラグインの分担は[設計](docs/design.md)にあります。

## 使い方

`sdb.config.ts` に、元データの場所と、どの列をどう検索するかを書きます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { contains, exact, prefix } from "static-db-builder/engine/parquet"

export default {
  source: csv("./items.csv"),
  indexes: {
    items: {
      byId: exact("id"),
      suggest: prefix("title"),
      search: contains("title", { filterBy: "category" }),
    },
  },
}
```

`npx sdb build` を実行すると、次の 2 つができます。

- `public/sdb/`: 検索用の索引。サイトと一緒に配信します。Git には入れません
- `src/sdb.generated.ts`: 列の型と検索の一覧。アプリから読み込みます。Git に入れます

```ts
import { createClient, httpFiles } from "static-db-builder/client"
import { search, type Rows } from "./sdb.generated.ts"

const db = await createClient(search, { files: httpFiles("/") })

await db.items.byId("001")
await db.items.suggest("防水")
await db.items.search("スピーカー", { where: { category: "音響" } })
type Item = Rows["items"]
```

### フォルダに置いたファイルをすべて検索する

`data` フォルダに CSV か Parquet を置き、`dataFolder()` を `plugins` に入れると、すべてのファイルを検索できる索引を作れます。`host` には、索引を置く場所を書きます。次は Amazon S3 の例です。

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { s3 } from "static-db-builder/host/s3"
import { dataFolder } from "static-db-builder/preset/data-folder"

export default defineConfig({
  plugins: [dataFolder()],
  host: s3({ region: "ap-northeast-1", bucket: "my-data" }),
})
```

`npx sdb deploy` を実行すると、`data/items.csv` を `db.items.query({ where: { category: "音響" } })` のように検索できます。バケットの準備と、Google Cloud Storage、Azure Blob Storage、Cloudflare R2 に置く書き方は、[クラウドにデプロイする](#クラウドにデプロイする)を参照してください。

`dataFolder()` は、書いていない設定に次の値を入れます。

| 設定 | 値 |
|---|---|
| `source` | `folder("data")`。`data` フォルダの直下にあるすべての CSV と Parquet。ファイル名を表の名前にする |
| `indexes` | すべての表に [`query()`](#自由な条件で検索する) を付ける |

- フォルダは `dataFolder("./tables")` のように変えられます。
- フォルダの表は、すべての行と列をアップロードします。公開しない列があるときは、`select` で公開する列を指定してください。
- `query()` は初回に表の全行を読みます。そのため、10 MiB を超えるファイルがあるとビルドを止めます。`indexes` にその表の検索を書くと、ビルドできます。
- 自分で書いた設定が優先されます。`indexes` は表ごとに置き換えます。次の設定では、`items` は `byId` だけになり、ほかの表には `query()` が付きます。

```ts
export default defineConfig({
  plugins: [dataFolder()],
  indexes: { items: { byId: exact("id") } },
})
```

- `source` を書いた場合は、`data` フォルダを読みません。`indexes` も書いてください。

`plugins` に入れるプラグインは、自分でも作れます。`name` と、設定の一部を返す `config()` を持つオブジェクトです。型は `static-db-builder/config` の `ConfigPlugin` です。`config()` は、`sdb.config.ts` に書かれた設定を受け取ります。元データを調べて `indexes` を決める場合は、`indexes` に関数を書きます。`sdb versions list` と `sdb versions deploy` はこの関数を呼ばないので、元データがなくても前のバージョンに戻せます。2 つのプラグインが同じ設定を返したときは、エラーになります。`sdb.config.ts` にその設定を書くと、書いた値を使います。

### 設定ファイルで列名を補完する

最初のビルドが終わったら、設定を `defineConfig<Rows>()` で囲みます。エディタが表と列の名前を補完し、存在しない列名をエラーにします。

```ts
// sdb.config.ts
import { defineConfig } from "static-db-builder/config"
import { csv } from "static-db-builder/source/csv"
import { exact, prefix } from "static-db-builder/engine/parquet"
import type { Rows } from "./src/sdb.generated.ts" // sdb build が作るファイル

export default defineConfig<Rows>({
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id"), suggest: prefix("title") } },
})
```

- 補完に出る列は、最後にビルドしたときのものです。元データの列を変えたら、`npx sdb build --update` で型を作り直します。型が古いままその列を書くと、エラーの中に `RunSdbBuild` と表示されます
- 生成ファイルがまだないときは、`import type` の行がエラーになります。`sdb build` はそのまま実行でき、終わるとエラーは消えます
- `order` には DuckDB の式を書けるので、列名の検査はビルド時に行います
- `defineConfig` で囲まなくても、ビルドの結果は同じです

### 期待する検索結果を確かめる

設定の `check.expect` に、検索と期待する結果を書きます。`sdb build` は、新しい索引に切り替える前にこの関数を実行します。

```ts
// sdb.config.ts
import assert from "node:assert/strict"
import type { Database, Rows } from "./src/sdb.generated.ts"

export default defineConfig<Rows>({
  source, indexes,
  check: {
    async expect(db: Database) {
      const hits = await db.items.search("スピーカー")
      assert.equal(hits[0].id, 1)
      assert.equal((await db.items.byId(2))[0].title, "防水ケース")
    },
  },
})
```

- 関数がエラーを投げるか `false` を返すと、ビルドを止めて前の索引を残します。
- 生成した `Database` 型を使うと、検索の引数と返却列を型検査できます。[設定の全文と併用例](docs/check.md)
- `db` の使い方はアプリと同じです。`pagefind()` の検索も Node.js で実行するので、ブラウザは要りません。
- `sdb check` は、いま手元にある索引で同じ関数を実行します。
- 前回の索引と答えや読取量を比べる方法は、[検索を比較する場合](#検索を比較する場合)にあります。両方を書くこともできます。

### 検索の設定を比べて選ぶ

`benchmarks/<名前>.bench.ts` に検索の質問と設定の候補を書くと、`sdb benchmark` が現在の設定と候補を同じデータで試し、正解数と読取量を表で表示します。選ぶ基準を書いておくと、基準に合う候補と、`sdb.config.ts` の直し方も表示します。[書き方と結果の読み方](docs/benchmark.md)

アプリは `sdb.config.ts` を読み込みません。元データの場所や DuckDB はアプリに含まれません。

Cloudflare Workers の静的アセットから読む場合は、`files` を `httpFiles("https://assets.local/", (url) => env.ASSETS.fetch(url))` にします。

### 検索の種類

| 書き方 | 返すもの |
|---|---|
| `exact("id")` | 列の値が一致する行 |
| `prefix("title")` | 列の値が入力で始まる行 |
| `contains("title")` | 列の値に入力が含まれる行。入力は 2 文字以上 |
| `inverted("title")` | 入力から作った語のどれかを含む行と、その行に一致した語。[似た文字列を探す](#似た文字列を探す)を参照 |
| `covers("geometry")` | 指定した緯度と経度を含む区域。[点を含む区域を探す](#点を含む区域を探す)を参照 |
| `all()` | すべての行 |
| `query()` | 呼び出すときに渡した条件に合う行。[自由な条件で検索する](#自由な条件で検索する)を参照 |
| `static-db-builder/engine/sstable` の `exact("id")` | 列の値が一致する行を、1 つのファイルの一部から。試験中。[キー順に並べた 1 つのファイルから探す](#キー順に並べた-1-つのファイルから探す試験中)を参照 |
| `pagefind({ … })` | 語が一致する行を、関連の強い順に。[記事を Pagefind で検索する](#記事を-pagefind-で検索する)を参照 |

- `filterBy` に指定した列の値は、検索するときに `where` で渡せます。`where: { category: ["音響", "小物"] }` のように複数の値を渡すと、どれかに一致する行を返します。件数の多い語は `filterBy` の値ごとにファイルを分けるので、`where` を付けると読取量が減ります。
- `contains` と `inverted` は、列の値を短い語に分けた転置索引を使います。分け方は `tokenize` で選びます。`"bigram"`（既定）は 2 文字ずつ、`"trigram"` は 3 文字ずつ、1 文字ずらしながら分けます。`trigram` は 1 語に一致する行が減る代わりに、語の種類が増え、`contains` の入力は 3 文字以上になります。
- `normalize` には、文字を比べる前にかける変換を順に並べます。検索語と元データの両方に同じ変換をかけます。返す行の文字は元のままです。指定しない場合は変換しません。

  | 変換 | 内容 |
  |---|---|
  | `"nfkc"` | Unicode の NFKC 正規化。全角と半角などをそろえる。`①` と `1`、`㈱` と `(株)` も同じ文字になる |
  | `"lowercase"` | 小文字にする |

  `contains("title", { normalize: ["nfkc", "lowercase"] })` とすると、`ｽﾋﾟｰｶｰ` で「スピーカー」が見つかります。
- 1 つの文書が複数の行に分かれている場合は、`document` に文書を表す列を指定します。
- `order` には、行の並べ替えに使う列名か DuckDB の式を指定します。
- 完全一致で見つからないときだけ `contains` で探す場合は、完全一致と同時に `db.items.search.preload(text)` を呼ぶと、語の辞書を先に読めます。
- 1 つの表に検索をいくつでも付けられます。検索ごとに専用のファイルを作るので、検索を足すと索引の容量が増えます。

### 点を含む区域を探す

`covers()` は、緯度と経度を渡すと、その点を含む区域の行を返します。市区町村の境界から、ある地点の市区町村を調べるときなどに使います。

```ts
import { covers } from "static-db-builder/engine/parquet"

indexes: { areas: { at: covers("geometry") } }
```

```ts
const rows = await db.areas.at({ latitude: 35.6812, longitude: 139.7671 })
```

- 列には、GeoJSON の `Polygon` か `MultiPolygon` を文字列で入れます。座標は WGS 84 の経度、緯度の順です。DuckDB の `spatial` 拡張では `ST_AsGeoJSON(geometry)::VARCHAR` で作れます。
- 返す行には、形の列が入りません。含む区域がなければ空の配列を返し、区域が重なる場所では複数の行を返します。隣り合う区域が共有する境界線の上の点は、どちらか一方の区域だけに含めます。形の列が NULL の行と、座標のない空の区域は索引に入りません。
- 区域は地図のタイルと同じ格子で切り分け、1 回の検索で 1 ファイルを読みます。格子の細かさは `covers("geometry", { level: 14 })` のように 1 から 15 で指定します。既定は 15 で、東京付近では約 1 km 四方です。小さくすると区域を切り分ける数が減り、1 つの格子に入る境界が増えます。
- 座標は約 1 cm の単位に丸めて保存します。経度 180 度をまたぐ区域は、180 度で分けた `MultiPolygon` にします。緯度が約 ±85.05 度より外の点には対応せず、空の配列を返します。

### 似た文字列を探す

`inverted("title")` は、語を引く `terms` と、行を引く `matches` に分かれています。読む語の選び方と点数の付け方は、アプリのコードに書きます。次の例は、件数の少ない語を 8 つまで選び、一致した語の重みを足して並べます。

```ts
// sdb.config.ts の indexes.items に similar: inverted("title") と書いた場合
const terms = (await db.items.similar.terms("防水スピーカ"))
  .sort((a, b) => a.df - b.df)
  .slice(0, 8)
const hits = await db.items.similar.matches(terms)
const ranked = hits
  .map((hit) => ({ row: hit.row, score: hit.terms.reduce((sum, term) => sum + term.idf, 0) }))
  .sort((a, b) => b.score - a.score)
```

- `terms(text)` は、入力から作った語のうち索引にあるものを返します。`df` は語を含む文書の数、`idf` は `ln(全文書数 / df)` です。珍しい語ほど `idf` が大きくなります。
- `matches(terms)` は、渡した語のどれかを含む行を `{ row, terms }` の配列で返します。`terms` は、渡した語のうちその行に一致したものです。全列の値が同じ行は 1 つにまとめます。
- `filterBy` を指定した場合は、`matches(terms, { where: { category: "音響" } })` のように絞り込めます。
- 件数の多い語を渡すと、その語を含む行をすべて読みます。`df` を見て、読む語を選んでください。
- `access` には、よく使う検索の大きさを書きます。ファイルの分け方だけに使うので、この値を超える検索も同じ結果を返します。

  | 設定 | 内容 |
  |---|---|
  | `termsPerQuery` | 1 回の検索で引く語の数。既定は 8 |
  | `unfilteredDf` | `where` を付けずに読む語の、`df` の上限。これより件数が多く、1 回で読むには大きい語は、`filterBy` の値ごとにファイルを分ける。既定は 1。`filterBy` を指定した場合だけ使える |

### 自由な条件で検索する

`query()` を付けた表は、絞り込み、並べ替え、件数、返す列を呼び出すときに指定できます。

```ts
// sdb.config.ts
import { query } from "static-db-builder/engine/parquet"

indexes: { items: { query: query() } }
```

```ts
await db.items.query({
  where: { category: "音響", price: { lt: 5000 } },
  orderBy: { price: "asc" },
  limit: 20,
  select: ["id", "title", "price"],
})
```

初回に表の全行を読み、2 回目からは読み込んだ行を使います。行が多い表を `id` などの決まった列で引く場合は、`exact` などを使うと読取量が減ります。

| 条件 | 書き方 |
|---|---|
| 一致、空欄 | `category: "音響"`、`note: null` |
| 不一致、空欄以外 | `{ not: "音響" }`、`{ not: null }` |
| いずれかに一致 | `{ in: ["音響", "小物"] }` |
| 大小 | `{ gte: 100, lt: 500 }`（`lt`、`lte`、`gt`、`gte`） |
| 文字列 | `{ contains: "防水" }`、`{ startsWith: "防水" }`。大文字と小文字、全角と半角を区別する |
| 文字列（変換してから比べる） | `{ contains: "ｽﾋﾟｰｶｰ", normalize: ["nfkc", "lowercase"] }` |
| どれかの条件に合う | `OR: [{ category: "音響" }, { price: { lt: 500 } }]` |

- 並べた条件は、すべてに合う行を返します。空欄の行は、`null` と `{ not: null }` 以外の条件には合いません。
- `orderBy` は、昇順でも降順でも空欄を最後に並べます。複数の列で並べる場合は `[{ category: "asc" }, { price: "desc" }]` と書きます。`orderBy` がない場合は、設定の `order` の順に返します。
- 値が `undefined` の条件はエラーになります。条件を付けない場合は、その列を `where` に書かないでください。
- リストの列は、絞り込みと並べ替えに使えません。
- フォームやリクエストの値を渡すときは、`String(value)` などで型をそろえてください。`{ not: null }` のようなオブジェクトを受け取ると、別の条件として扱います。
- 索引のファイルを配信していれば、`where` で外した行も `select` で外した列も読めます。見せてはいけないデータは、設定の `select` か元データで除いてください。

### SQL で集計や結合をする

設定の `queries` に `sql()` を書くと、`query()` か `all()` を付けた表を SQL で検索できます。SQL の実行には [Squirreling](https://github.com/hyparam/squirreling) を使うので、一緒にインストールします。

```sh
npm install --save-exact squirreling@0.17.17
```

```ts
// sdb.config.ts
import { query, sql } from "static-db-builder/engine/parquet"

indexes: { items: { query: query() } },
queries: { sql: sql() },
```

```ts
const max = 5000
const rows = await db.sql<{ category: string; n: number }>`
  select category, count(*) as n from items where price < ${max} group by category
`
```

- `${max}` のように埋め込んだ値は、SQL の文字列にはつながず、値として渡します。複数の値は `category in (${["音響", "小物"]})` と書きます。列名や表名は埋め込めません。
- 使う表の全行を読んでから実行します。アプリのコードは gzip で約 56 KB 増えます。条件が決まっている検索には `query()` を使ってください。
- 結果の型は SQL から決まらないので、必要な場合は `db.sql<型>` と書きます。
- 使える構文は Squirreling の README にあります。空欄は `query()` と同じく最後に並べます。件数や整数の合計は `number` で返し、2 の 53 乗を超える合計は誤差が出ます。
- 絵文字などの U+FFFF を超える文字と、全角英数字など U+E000 から U+FFFF の文字が混ざる列では、文字列の順序が `query()` や DuckDB と異なります。

### キー順に並べた 1 つのファイルから探す（試験中）

`static-db-builder/engine/sstable` の `exact()` は、行を列の値の順に並べて 1 つのファイルに書き、一致する行を含む部分だけを読みます。返す行は、Parquet のエンジンの `exact()` と同じです。範囲を指定して読める `r2()`、`s3()`、`objectStorage()` で使えます。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/sstable"

indexes: { items: { byId: exact("id") } },
```

```ts
const rows = await db.items.byId("a1")
```

アプリの `createClient` には、`files` と `range` を渡します。書き方は [R2 や S3 にデプロイする](#r2-や-s3-にデプロイする)の例と同じです。

- 検索 1 つにつき、データのファイル `data.sst` と索引のファイル `index.zst` を作ります。Parquet のエンジンの `exact()` は行数に応じてファイルの数が増えます。このエンジンでは行数が増えてもファイルの数は変わりません。
- 最初の検索で索引を全部読み、同じクライアントで使い続けます。2 回目以降は、1 回の検索で `data.sst` の一部を 1 回読みます。索引は、行の合計が大きいほど大きくなります。クライアントは検索のたびに作らず、使い回してください。
- 列は文字列、`integer`、`bigint` のどれかで、空の値を含められません。同じ値の行が複数ある場合、返す順序は決まっていません。
- Workers の静的アセットのように範囲を指定して読めない置き場所では、ビルドを止めます。
- ファイルの形式は SDB 独自のもので、次のリリースで変わることがあります。形式が変わったときは、索引を作り直します。

### エンジンを作る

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
- ファイルは `data/<engine の名前>/<表>/` に置きます。`manifest.json` の `engines` には、engine の名前ごとに形式の番号とプラグインが書いた情報を記録します。
- 複数の表のファイルをまとめて配置する場合は、`Engine` と `EngineBuilder` を実装します。Parquet のエンジンはこの方法で作っています。

1 つの表に、別のエンジンの検索を並べて書けます。

```ts
indexes: { articles: { byId: exact("id"), search: pagefind({ /* … */ }) } }
```

### 列の型

型は元データから決めます。Parquet とカタログは、元の型を使います。CSV は、すべての値が元の文字に戻せる列だけを数値、真偽値、日付にします。`000042`、`1.10`、32 ビットに収まらない整数を含む列は文字列のままにし、理由を表示します。型を指定する場合は DuckDB の型名を書きます。

```ts
source: csv("./items.csv", { types: { code: "INTEGER" } })
```

2 回目からは、`sdb.generated.ts` に書いた型のまま読めるかを確かめます。次の場合はビルドを止め、前回の索引を残します。

- 前回の型では読めない値がある
- 空欄がなかった列に空欄がある
- 列が増えた、または無くなった
- SDB の更新で、[日本語の検索](#日本語の表記の違いに対応する)などの規則のバージョンが変わった

変更を受け入れる場合は `npx sdb build --update` を実行します。

索引には、元データのすべての列が入ります。公開しない列がある場合は、公開する列を `select` に書きます。

```ts
select: { items: ["id", "title", "category"] }
```

### 出力先

```ts
export default {
  source, indexes,
  host: local("./apps/web/public/sdb"),      // 既定は local("./public/sdb")
  output: "./apps/web/src/sdb.generated.ts", // 既定は ./src/sdb.generated.ts
}
```

`host` には、索引を置く場所を書きます。`local()` は `static-db-builder/host/local` から読み込みます。

- `local()` には、サイトとして公開するフォルダの中に、索引専用のフォルダを指定します。ビルドのたびにフォルダごと置き換えるので、ほかのファイルがあるとエラーで止まります。
- アプリの `httpFiles()` には、公開するフォルダの URL を渡します。上の例では `httpFiles("/")` です。GitHub Pages のように `/<リポジトリ名>/` で公開する場合は、`httpFiles("/<リポジトリ名>/")` にします。
- ほかの置き場所は[置き場所を選ぶ](#置き場所を選ぶ)にあります。

`output` に別のファイルがある場合は、上書きせずに止まります。クラウドのストレージに置く場合は、[クラウドにデプロイする](#クラウドにデプロイする)を参照してください。

### 複数の表

表ごとに検索を書きます。検索の名前は、表が違えば同じでも構いません。

```ts
source: csv({ items: "./items.csv", shops: "./shops.csv" }),
indexes: {
  items: { byId: exact("id") },
  shops: { byId: exact("id"), all: all() },
}
```

フォルダの CSV と Parquet をまとめて読む場合は、`static-db-builder/source/folder` の `folder("./data")` を使います。`items.csv` が表 `items` になります。

FDL の表を使う場合は、`source` を `static-db-builder/source/fdl` の `fdl(url)` にして `schema` を指定します。`indexes` の名前は、カタログの表の名前にします。

## コードで列を宣言する

検索の条件を関数で書く場合や、記事検索のエンジンを使う場合は、列をコードで宣言します。

`search-spec.ts` に列と検索を書き、ビルドとアプリで共有します。

```ts
import { integer, table, text } from "static-db-builder"
import { allRows, parquet, exact, prefix } from "static-db-builder/engine/parquet/client"
import { workersAssets } from "static-db-builder/host/workers-assets"

const articles = table({ id: integer(), title: text() })
export const spec = {
  indexes: {
    catalog: parquet(articles, {
      byId: exact(articles.id),
      suggest: prefix(articles.title),
      all: allRows(articles, { order: ["id"] }),
    }),
  },
  destination: {
    host: workersAssets(), pin: { bundled: true },
    path: "data", manifest: "manifest.json",
  },
} as const
```

```ts
// sdb.config.ts
import { parquet } from "static-db-builder/source/parquet"
import { spec } from "./search-spec.ts"

export default {
  ...spec,
  source: parquet("./articles.parquet"),
  outDir: "./dist",
}
```

`sdb build` で作った `dist/data` をサイトに置きます。ブラウザでは次のように呼びます。

```ts
import { createClient } from "static-db-builder/client"
import { spec } from "./search-spec.ts"

const db = await createClient(spec, {
  async files(path) {
    const res = await fetch("/" + path)
    if (res.status === 404) return null
    if (!res.ok) throw Error(String(res.status))
    return res.arrayBuffer()
  },
})
const hits = await db.catalog.suggest("地図") // { id: number, title: string }[]
const rows = await db.catalog.byId(42)       // 文字列を渡すと型エラー
const list = await db.catalog.all()
```

- `integer()` と `real()` は number、`bigint()` は符号付き64ビットの bigint、`text()` は string、`boolean()` は boolean です。`date()` は UTC 零時の Date、`timestamp()` はミリ秒精度の Date です。ミリ秒未満の値はビルドで拒否します。
- `nullable(list(nullable(text())))` は `(string | null)[] | null` です。完全一致と前方一致の鍵に NULL がある場合は入力側で除きます。
- ビルドは入力表の全列を照合します。列の追加・削除、型違い、許容していない NULL は、入力を変換するか宣言を修正してから再実行してください。未対応の型は取り込み前に変換します。
- 宣言付きの Parquet の manifest は v4 です。別に配備した読み手がある場合は、例えば `destination.reader: { versions: [1, 3] }` として対応範囲を明示します。この例では v4 の配布前に停止します。未指定時は同梱の通常版を想定します。
- 分割数を試す場合は `tables: { byId: { layout: { buckets: 16 } } }` をビルド設定に追加します。警告と `engines.parquet.bucketOverrides.byId` に既定値と指定値が出ます。ファイル枠と読取上限の検査は同じです。

[3サービスの例](examples/README.md) では地域条件や配列も扱います。

## 記事を Pagefind で検索する

`query()` と `contains()` は、入力した文字を含む行を返します。語の一致で探し、関連の強い順に並べる場合は Pagefind を使います。

```ts
// sdb.config.ts
import { exact } from "static-db-builder/engine/parquet"
import { pagefind } from "static-db-builder/engine/pagefind"

indexes: { articles: {
  byId: exact("id"),
  search: pagefind({
    fields: ["title", "body"],  // 検索する列
    filterBy: ["kind"],         // where で絞り込む列
    select: ["id", "title"],    // 返す列
    language: "ja",
  }),
} }
```

日本語・中国語・タイ語の索引では、検索する語も `language` の言語で分けます。ページの `<html lang>` が違っていても、`check.expect` や `sdb benchmark` と同じ結果になります。英語のように空白で区切る言語の索引を使うページでは、`<html lang>` に日本語・中国語・タイ語を指定しないでください。`foo-bar` のように記号でつながった語が見つからないことがあります。

### 日本語の表記の違いに対応する

`language: "ja"` は、日本語の文を語に分けます。読みや送り仮名の違いにも対応する場合は、`"ja"` の代わりに `japanese()` を渡します。

```sh
npm install -D kuromojin
```

```ts
import { japanese } from "static-db-builder/engine/pagefind/japanese"

search: pagefind({
  fields: ["title", "body"],
  select: ["id", "title"],
  language: japanese({
    aliases: { "Queria": ["クエリア"] },  // 省略できる
  }),
})
```

| 記事の表記 | 見つかる検索語 |
|---|---|
| `ＡＰＩ` | `API`、`api` |
| `取り扱い` | `取扱い`、`とりあつかい` |
| `サーバー` | `さーばー` |
| `Queria`（`aliases` に書いた語） | `クエリア`、`くえりあ` |

- 漢字の読みで見つけない場合は `japanese({ readings: false })` と書きます。`こうかい` のようにかなで検索すると、`公開` と `後悔` の両方が見つかるためです。カタカナの語は、`readings: false` でもひらがなで見つかります。
- `aliases` には、記事にある語と、その語を見つけたい別の名前を書きます。逆向きには働きません。上の例では、`クエリア` とだけ書いた記事は `Queria` で見つかりません。別の語の一部には一致しないので、`京都` の別名は `東京都` に付きません。
- `子供` と `子ども` のような漢字とかなの書き分けや、`読んだ` と `読む` のような活用形の違いは、別の書き方として加えません。必要な語は `aliases` に書きます。
- 別の書き方はビルド時に求めて索引に加えます。辞書はアプリに入りません。索引は `"ja"` より大きくなります。
- `sdb.generated.ts` には、規則のバージョンが `// Search rules: japanese 1` のように入ります。SDB の更新でこのバージョンが変わると、検索結果が変わることがあるので、`sdb build` は止まります。受け入れる場合は `npx sdb build --update` を実行します。
- 検索する文字のそろえ方が `"ja"` と違います。切り替えるときは、索引とアプリを一緒に配布します。

### アプリから検索する

ブラウザでは、`createClient` に `baseURL` も渡します。

```ts
const db = await createClient(search, { files: httpFiles("/"), baseURL: location.origin + "/" })
const detach = db.articles.search.attach(document.querySelector('input[type="search"]')!)
// 入力後
const hits = await db.articles.search("地図", { limit: 10, where: { kind: "記事" } })
const [article] = await db.articles.byId(hits[0].row.id)
// 画面を破棄するときに detach()
```

設定の `check` から `db.articles.search()` を呼ぶと、ビルド中に Node.js で検索し、結果と読取量を検査できます。ブラウザの用意は要りません。`check` の書き方は[期待する検索結果を確かめる](#期待する検索結果を確かめる)と[検索を比較する場合](#検索を比較する場合)にあります。Pagefind のバージョンか `language` の言語を変えたときは、公開中の索引と比べられません。SDB の更新で比べられなくなることもあります。その場合はエラーで知らせるので、最初のビルドだけ `check.reference` を `null` にします。

コードで宣言する場合は、`static-db-builder/engine/pagefind/client` の `pagefind(articles, { fields: [articles.title], … })` を使います。この場合、`attach` は `db.articles.attach(input)` です。

- 記事に使える列は NULL を含まない文字列です。select は返却列の指定です。公開できないデータは入力から除いてください。
- Pagefind はビルド側に pagefind 1.6.0 を追加します。置き場所には Pagefind の JS と WASM、索引、返却列をまとめた JSONを置きます。ブラウザが指定された baseURL のコードを実行するので、自分が管理する置き場所を指定します。入力列・絞り込み列・言語は required、版ごとのパスと初期化・先読みの処理は automatic、ランキングの重みは tunable です。検索欄を `db.articles.search.attach(input)` で指定すると、初回フォーカスで初期化します。返却列が1回の取得に収まるときは初期化と並列に読みます。収まらないときは行番号の範囲ごとにまとめ、上位 limit 件に必要な範囲だけを取得します。取得済みのファイルは同じクライアントで再利用します。旧版からの移行には再ビルドが必要です。接続時にフォーカス中ならその場で初期化します。検索欄を接続しない場合も検索できます。語ごとの先読みは任意で `db.articles.search.preload(q)` を呼びます。
- 絞り込みは件数制限より先に行います。検索の設定ごとの結果と読取量は [sdb benchmark](docs/benchmark.md) で比較できます。

## 独自の検索条件を渡す場合

以下の関数を使った低水準の表宣言は createTableClient で開きます。通常の検索は上のエンジン宣言と createClient を使います。Parquet の索引名は物理表の名前にも使うため、グループをまたいで一意にしてください。

```ts
import { exact, type Destination } from "static-db-builder"
import { workersAssets } from "static-db-builder/host/workers-assets"

type Item = { id: string, label: string, category: string }
type Query = { value: string, categories: Set<string> }
export const indexes = {
  byLabel: exact<Query, Item>("label", {
    key: (q) => q.value,
    order: ["id"],
    accept: (q, row) => q.categories.has(row.category),
  }),
}
export const auxiliary = { categories: { kind: "plain", order: ["category"] } } as const
export const destination: Destination = {
  host: workersAssets(), path: "data", manifest: "meta.json", pin: {bundled: true},
}
```

完全一致では `rows` を省くと、入力 Parquet の合計バイト数を使います。カタログから読む場合は先頭最大 65,536 行を Zstd 圧縮した標本から全体の容量を推定します。先頭の行幅が偏ると見積もりも偏ります。

完全一致の自動配置では、1 キーの読取上限を `max(64 KiB, そのキーだけの行の大きさ)` とします。分割の平均サイズは 64 KiB の 1/4 と単体サイズ上限の半分の小さい方を目安にします。64 KiB と 1/4 は仮の値です。将来は置き場所の「遅延 × 帯域」から決める予定です。

必要な分割数を 2 のべき乗に切り上げ、manifest と固定出力を除いたファイル枠を自動索引間で分けます。

- 枠内ならファイル全体を読みます。読取上限を超えた区画で、1 キーだけを通常の Zstd Parquet に書いてもフッター込みで上限を超える場合、そのキーだけ専用ファイルに移します。残りは元の区画に Parquet V2 エンコードで書き直します。なお上限を超える場合はビルドを止めます。manifest には `large[表名][キー]` に専用ファイルの番号だけを記録します。専用ファイルがある場合は `sdb: 3`、ない場合は `sdb: 1` です。旧形式 2 の索引は再生成し、Reader と一緒に切り替えてください。
- 枠を超えた場合、範囲指定ができない置き場所では枠内の分割数で丸読みし、読取上限を守れなければ停止します。範囲指定ができる場合は平均 1 MiB を目安にまとめ、キー順に並べた Parquet を 2,048 行単位の行グループに分けます。manifest には各グループのキーの最小・最大、開始位置、長さ、復号に使うフッターを記録します。manifest の取得後は該当グループの連続範囲を 1 回で読みます。その範囲が上限を超えても、全行が同じキーなら許容します。他のキーを含むときはビルドを止めます。

`destination.limits` の `maxReadBytes` で 64 KiB を変更できます。分離後も置き場所の `maxFiles` と `maxFile` は守ります。複数のキーを引く API 全体には、1 キーの上限を適用しません。

検索比較を設定した自動配置では、全応答が一致し、読取量・回数・段数の合計と p95 がそれぞれ前回版以下の場合に切り替えます。p95 は小さい順に並べた上で、件数の 95% を切り上げた順位の値です。時間は記録だけに使います。

部分取得には `createClient` の第 2 引数に `range` を渡します。読みたいキーに対応する範囲はプランナーが manifest から引きます。

### 文字列キーの分割

完全一致、語の辞書と転置表、絞り込み列の値で分ける表では、[Iceberg の文字列の bucket 変換](https://iceberg.apache.org/spec/#bucket-transform-details)を使います。たとえば 17 分割なら manifest の表に `"hash": "bucket[17]"` と記録します。数字だけのコードも文字列として扱い、先頭のゼロを保持します。

以前の `poly131` とは分割先が変わります。旧 manifest は読み取りと参照版の検査で拒否します。移行時は同じ入力から索引を再生成し、旧 Reader で得た検索結果と照合してから、manifest・索引・Reader を一緒に切り替えてください。manifest だけを書き換えると正しいファイルを引けません。

### 転置索引の自動配置

`contains` と `inverted` では、語辞書と転置表を別々に見積もります。どちらも語をキーにしたハッシュ表です。クライアントはビルドが生成した manifest から分割先を引きます。

- 各表の先頭最大 65,536 行を Zstd 圧縮して全体の容量を推計します。読取量の目安を B（既定 64 KiB）とすると、語辞書は平均 B / (2 × termsPerQuery)、転置表は平均 B / 8 が目安です。`contains` と、termsPerQuery が 1 の場合は両方とも B / 8 を使います。辞書は入力から作った語をすべて引くので、読むキー数は termsPerQuery を超えることがあります。
- 転置表では、キーごとの実際の行数に平均行幅を掛けた値が B / 4 を超えると、ファイル枠の範囲で行数の多い順に単独のファイルに分けます。該当するキーとファイル番号を manifest の `large` に記録します。この場合は manifest の版が 3 になるため、先に Reader を更新します。
- 複数語はファイル単位で読み、枠が足りなければ分割数を枠内の 2 のべき乗に抑えます。B は配置の目安です。置き場所のファイル数・単体サイズの上限は厳守します。前回版と比較するときは全応答、合計、p95 に加え、質問群の先頭の読取予算も検査します。
- 1 語の転置表を単独の Zstd Parquet にしたサイズが B を超える語を大きな語として扱います。小さな語を除くため、試し書きの候補は行の JSON バイト数と列数から見積もります。この見積もりは厳密な上界ではありません。
- 大きな語のうち、文書数が `unfilteredDf` 以下のものは、絞り込みなしで読むことがあるので単独ファイルにまとめます。`unfilteredDf` を超えるものは、`filterBy` の値を `bucket[N]` で分けます。`contains` は `unfilteredDf` が 1 の場合と同じです。NULL は別区画です。取得後に列値も照合するので、ハッシュが衝突しても絞り込みの対象外の行を返しません。
- 分割数は、対象の語を個別に試し書きした平均バイト数と読取予算から求めます。最大の語がファイル上限に収まるために必要な数も考慮します。列の値の種類と、NULL 用の枠を引いた後の語あたりのファイル枠を上限に、2 のべき乗で決めます。配置後に実際のファイル数とサイズも検査します。
- manifest の `filtered` に絞り込み列の値ごとに読む語とグループ番号、`allocation` に各表が使用するファイル数を記録します。manifest 自身は含みません。旧版からの移行では辞書の列も変わるので、同じ入力を新旧の読み手で別々に検査してください。旧版と新しい読み手の混在はサポートしません。


### ファイル枠を確認する

`build(config)` の返り値と `SDB audit` の `fileBudget` を見ます。

- `limit` は置き場所と設定を合わせた上限です。`used` は各プラグインが書いたファイルと manifest の合計です。Parquet の表ごとの実ファイル数は `engines.parquet.allocation`、外部範囲一覧の数は `engines.parquet.directories` に出ます。
- 残りのファイル数は、必要な数が少ない表から順に割り当てます。設定に書いた順番は、分割数に影響しません。
- `constrained` は枠で分割を減らした表だけを示します。`requested` は枠がない場合の分割数、`planned` は採用した分割数です。空の区画や専用ファイルがあると実ファイル数とは異なります。
- `queries` は検査で再生した件数、`increasedQueries` は枠の影響で読取量が増えた件数です。複数の表を読む検索も入力 1 件につき 1 回数えます。同じ順序で比較し、前方一致を含む場合は最初の検索に範囲一覧の取得も含めます。枠で減らした表があり、検査用の検索がない場合は `null` です。

分割を減らした表と検査用の検索が両方あるときは、同じ入力からファイル数の制約だけを外した比較用の索引一式も一時ディレクトリに生成します。追加の時間と空き容量が必要です。応答が変われば切り替えを止めます。比較用の索引は配布しません。

### 前方一致

```ts
import { prefix } from "static-db-builder";
import { createTableClient as createClient } from "static-db-builder/client";
import manifest from "./out/data/v.json" with { type: "json" };

const indexes = { suggest: prefix("labels", "label", { order: ["id"] }) };
// files(path) は同じ版からファイルを ArrayBuffer で取得する
const db = await createClient({ indexes, destination }, { files, manifest });
const rows = await db.suggest("東");
```

入力は 1 表です。カタログでは指定したスキーマの `labels`、Parquet 入力ではファイル群をその論理名で扱います。文字列列 `label` は NULL 不可です。プランナーは圧縮後の推定容量と残りのファイル枠から分割数を決めます。鍵の昇順、同じ鍵では `order` 順に並べ、連続する行をファイルに分けます。同順位も区別したい場合は一意になる列を最後に指定します。

前方一致では、各ファイルの最小と最大のキーを並べた「範囲一覧」を使います。プランナーは範囲一覧を manifest の `bounds` に残す案、別ファイルに置く案、分割する案を比べます。外部化で初回の転送量が減らないときは、置き場所の制約に収まる限り manifest に残します。

静的アセットでは同じ配備の manifest の `directories` から先読みする表を決めます。上の例では manifest を同梱し、外部範囲一覧がある場合だけ先頭ページを取得します。`{ files }` だけを渡すと、最初に manifest を取得するため 1 段増えます。

列をコードで宣言する場合や、`sdb deploy` が対応していないオブジェクトストレージを使う場合は、検査済みのビルド結果の `publish` に保存関数を渡します。失敗時は必ず例外を投げる関数を使ってください。1 データベースにつき専用のルートと単一の公開者を使います。

```ts
import { objectStorage } from "static-db-builder/host/object-storage"

// 公開側。config.destination は host: objectStorage() で入力版を固定しておく
const built = await build(config);
if (!built.publish) throw Error("Object storage host required");
await built.publish(put);

// アプリ側。files は同じルートから読む
const db = await createClient({
  indexes, destination: { host: objectStorage(), path: "data", manifest: "v.json", pin: { current: true } },
}, { files });
```

`builds/<revision>/` に全ファイルを書いた後、`current.json` に版と先読み対象を記録します。`buildProject()` でビルドした場合は、`current.json` の代わりに `current/<番号>.json` に書きます。クライアントは起動時に一度だけこれを読み、同じ版の manifest と先頭ページを並列取得します。先読みの一覧が manifest と違えば警告し、余分な先読みは無視し、不足分は検索時に読みます。必要な範囲一覧の破損や版の不一致はエラーです。既存の固定版を直接読む `pin: { version }` では current.json を使いません。

各 Parquet の最小・最大は出力した鍵列から求めます。範囲一覧を分けるかは、初回に減らせる転送時間と追加の 1 段にかかる時間で決めます。manifest の `engines.parquet.metadata.directories.labels.pages` に各分割の先頭ファイル番号、バイト数、分割時だけ最小・最大の鍵を載せます。先頭ページ以外は接頭辞に重なる未取得分だけを並列に読みます。全ページをクライアントごとにキャッシュし、取得に失敗したページは次回再試行します。

前方一致の比較では、検索ごとに段数が増えないことを検査します。取得が増えた場合は、その取得が既存の段に並列に加わり、その検索の総バイト数が前より小さいときだけ許可します。同じ量や別の検索での削減では通りません。

manifest 同梱時の初回検索は、範囲一覧を内蔵していれば 1 段、外部範囲一覧なら通常 2 段です。オブジェクトストレージは current.json の解決から数えると通常 3 段です。次からはデータの取得だけで済みます。分割した範囲一覧に未取得の該当ページがあれば 1 段加わります。同じ鍵が境界をまたいでも順番を保ちます。空の接頭辞には空配列を返します。旧版の `bounds` も読めます。新しい配置を使う前に読み手を更新してください。

外部化の比較では範囲一覧全体と、先頭ページに加えてもう 1 ページを読む案を比べます。分割案には追加ページの最大サイズと manifest の増加分も含めます。節約できるバイト数が `latencyMs × bytesPerSecond / 1000` を超え、ファイル枠に収まる場合に分割します。同点なら 1 ファイルにします。置き場所の単体サイズ上限は優先します。広い接頭辞が複数ページにまたがる場合や同じクライアントを使い続ける場合の所要時間は、この見積もりだけでは判断できません。

既定は仮定値の 50 ms、20,000,000 B/秒です。置き場所に合わせて変更する場合だけビルド設定に加えてください。

```ts
tables: {
  labels: { layout: { directory: { latencyMs: 20, bytesPerSecond: 5_000_000 } } },
}
```

`engines.parquet.directoryCosts.labels` で manifest 内の `inlineBytes`、外部範囲一覧と参照情報の `externalBytes`、外部範囲一覧単体の `wholeBytes`、分割の見積もり `splitBytes`、上位索引の増分 `indexBytes`、採用理由 `chosen.reason` を確認できます。上書き時は既定の判定 `baseline` も残します。

短い入力で大量の候補がある場合、全行を取得してから上位だけを表示すると読取量が増えます。アプリで順位を前計算できる場合は、補助表を `auxiliary: { ranked: lookup("key", { order: ["rank"] }) }` と宣言し、`db.ranked.get(key)` で引けます。全行を使う補助表は `all("code")` で並び順を指定します。どちらもパッケージのルートから import します。

### 表ごとの圧縮

Zstd は絞り込み列を持つ転置表と、絞り込み列の値で分ける表でレベル 9、その他は 3 が既定です。例として、保存容量を優先する場合はビルド設定に次の指定を加えます。

```ts
tables: { labels: { layout: { zstdLevel: 9 } } }
```

指定できるのは整数の 1〜22 です。manifest の `zstd` に各表の既定値と採用値を残します。Snappy による一部読みの表への指定はエラーになります。

## クラウドにデプロイする

`sdb deploy` は、索引をビルドし、アップロードし、配信先から読んで検査し、新しいバージョンに切り替えます。

```ts
// sdb.config.ts
import { csv } from "static-db-builder/source/csv"
import { exact } from "static-db-builder/engine/parquet"
import { s3 } from "static-db-builder/host/s3"

export default {
  source: csv("./items.csv"),
  indexes: { items: { byId: exact("id") } },
  host: s3({ region: "ap-northeast-1", bucket: "my-data" }),
}
```

バケットは先に作り、読み取り、書き込み、一覧ができる認証情報を環境変数に設定してください。設定ファイルと生成コードには、認証情報もバケット名も書き込みません。

| 配信先 | 書き方 | 環境変数 |
|---|---|---|
| Amazon S3 | `static-db-builder/host/s3` の `s3({ region, bucket })` | `AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY`、`AWS_SESSION_TOKEN`（一時的な認証情報の場合） |
| Google Cloud Storage | `static-db-builder/host/gcs` の `gcs({ bucket })` | `GOOGLE_OAUTH_ACCESS_TOKEN` |
| Azure Blob Storage | `static-db-builder/host/azure-blob` の `azureBlob({ account, container })` | `AZURE_STORAGE_SAS_TOKEN` |
| Cloudflare R2 | `static-db-builder/host/r2` の `r2({ accountId, bucket })` | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` |
| S3 と同じ API を持つサービス | `s3({ endpoint, region, bucket })`。`If-Match` と `If-None-Match` を付けた書き込みに対応している必要があります | S3 と同じ |

各クラウドの CLI でログインしている場合は、次のように一時的な認証情報を設定できます。

```sh
# AWS
eval "$(aws configure export-credentials --format env)"

# Google Cloud
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"

# Azure（<期限> は 2026-01-31T12:00Z のような形）
export AZURE_STORAGE_SAS_TOKEN="$(az storage container generate-sas --account-name <アカウント> --name <コンテナー> --permissions rcwl --expiry <期限> --auth-mode login --as-user --output tsv)"
```

- 1 つのバケットに複数の索引を置く場合は、`prefix: "items/"` のようにフォルダを分けます。
- R2 で管轄区域を指定したバケットには、`jurisdiction: "eu"` のように書きます。
- 1 ファイルの上限は 1 GiB です。
- アップロードする前の索引は、手元の `./.sdb/build` に書きます。`.sdb/` を `.gitignore` に加えてください。

アプリは、同じ場所からファイルを読みます。バケットか、その前に置いた CDN の URL を渡します。`prefix` を指定した場合は、URL の後ろに付けてください。

```ts
import { createClient, httpFiles, httpRange } from "static-db-builder/client"
import { search } from "./sdb.generated"

const url = "https://data.example.com/"
const db = await createClient(search, { files: httpFiles(url), range: httpRange(url) })
```

- ファイルは、認証なしで読めるように公開してください。ブラウザから別のドメインのファイルを読む場合は、CORS で `GET` と `Range` ヘッダーを許可します。
- CDN はストレージのサービスとは別に用意します。`current/` のファイルは `no-cache`、それ以外は 1 年間キャッシュできる `Cache-Control` を付けて置くので、CDN はこの指定に従う設定にしてください。バージョンを切り替えたときに、CDN のキャッシュを消す必要はありません。

Cloudflare Workers では、バケットを公開せずに読めます。次は R2 のバケットを `BUCKET` としてつないだ例です。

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

クライアントは、作ったときに使用中だったバージョンを読み続けます。

### 自分のサーバーに置く

S3 と同じ API を持つストレージを自分で動かしている場合は、`s3()` の `endpoint` に URL を書きます。

サーバーのフォルダを nginx などで公開する場合は、`local()` に `versioned: true` を付けます。`sdb deploy` は、そのフォルダにバージョンごとのファイルを書き、クラウドのストレージと同じように切り替えます。

```ts
import { local } from "static-db-builder/host/local"

host: local("/srv/sdb", { versioned: true })
```

アプリには、`/srv/sdb` を公開した URL を `httpFiles()` と `httpRange()` に渡します。サーバーでは `Cache-Control` を設定してください。次は nginx の例です。

```nginx
location /sdb/ {
  alias /srv/sdb/;
  add_header Cache-Control "public, max-age=31536000, immutable";
}
location /sdb/current/ {
  alias /srv/sdb/current/;
  add_header Cache-Control "no-cache";
}
```

- `sdb deploy` は、このフォルダに書き込めるマシンで実行します。別のマシンでビルドする場合は、手元のフォルダにデプロイしてから、rsync などで `builds/`、`versions/`、`current/` の順に送ります。`current/` を先に送ると、アプリがまだ届いていないファイルを読もうとします。
- 名前が `.` で始まるファイルは、書き込みの途中で使うものです。公開や転送の対象から外してください。
- `versioned` を付けない `local()` では、索引をアプリと一緒にデプロイします。バージョンの切り替えは、アプリのデプロイで行います。

### アップロードと切り替えを分ける

| コマンド | 動作 |
|---|---|
| `sdb deploy` | ビルド、アップロード、検査、切り替えを続けて行う |
| `sdb versions upload` | ビルド、アップロード、検査を行う。使用中のバージョンは変わらない |
| `sdb versions deploy <id>` | アップロード済みのバージョンに切り替える。前のバージョンに戻すときも使う |
| `sdb versions list` | アップロード済みのバージョンを、新しい順に表示する |

- アップロードや検査に失敗したときは切り替えません。もう一度実行すると、届いていないファイルだけを送ります。
- 検査では、ファイルの数と合計の大きさを確かめ、`check` に書いた検索を配信先のファイルで実行します。前の索引との比較は、アップロードの前に行います。
- ビルドを始めてから切り替えるまでの間に、別のデプロイが切り替えていた場合は、上書きせずに止まります。
- `<id>` は `327de512-dd37` のような形です。後ろの 4 文字が同じバージョンは、同じアプリで読めます。
- 過去のバージョンは消しません。不要になったら、`builds/` の中のフォルダと、`versions/` の中の同じ名前の JSON を消してください。

### 検索や列を変えたとき

使用中のバージョンは、検索の設定、列の型、ファイルの形式の組み合わせごとに記録します。`sdb build` は、その組み合わせの番号を生成コードに書きます。アプリは、自分の番号のバージョンだけを読みます。

| 変えたもの | 公開中のアプリ | 必要な作業 |
|---|---|---|
| データだけ | 新しい索引を読む | `sdb deploy` |
| 検索の設定、列の型 | 前の索引を読み続ける | `sdb deploy` の後に、新しい生成コードでアプリをデプロイする |

アプリのデプロイが必要なときは、`sdb deploy` がそのことを表示します。前の組み合わせのアプリが読むデータは、その後の `sdb deploy` では更新されません。

## 置き場所を選ぶ

`host` には、ファイルを置く場所のプラグインを書きます。SDB は、置き場所の上限に合わせてファイルを分けます。

| 置き場所 | プラグイン | 公開のしかた |
|---|---|---|
| アプリの公開フォルダ（GitHub Pages など） | `local("./public/sdb")`（既定） | アプリと一緒にデプロイする |
| Cloudflare Workers の静的アセット | `workersAssets({ directory: "./public/sdb" })` | アプリと一緒にデプロイする |
| サーバーのフォルダ | `local("/srv/sdb", { versioned: true })` | `sdb deploy` |
| クラウドのストレージ | `s3()`、`gcs()`、`azureBlob()`、`r2()` | `sdb deploy` |

次はオブジェクトストレージで往復時間を 30 ms と仮定する例です。

```ts
// sdb.config.ts
import { objectStorage } from "static-db-builder/host/object-storage"

export default { source, indexes, host: objectStorage({ latencyMs: 30 }) }
```

列をコードで宣言する場合は、`destination.host` に同じ値を書きます。ほかの置き場所を使う場合は、次の表の項目を持つオブジェクトを `host` に書きます。型は `HostPlugin` です。

| 項目 | `local()` | `workersAssets()` | `objectStorage()` |
| --- | --- | --- | --- |
| delivery | bundled（配備単位で固定） | bundled | versioned（current.json で選択） |
| maxFiles | 95,000 | 100,000（reserveFiles で 5,000 を他用途に確保） | null（個数制限なし） |
| maxFile（バイト） | 25 MiB | 25 MiB | 5 TiB − 5 GiB |
| range | false | false | true |
| latencyMs | null | null | null |

`local()` に `versioned: true` を付けると、delivery は versioned、maxFiles は null、maxFile は 1 GiB、range は true になります。

付けない場合の上限は、Cloudflare Workers の静的アセットに合わせています。ほかの静的ホスティングでファイル数や大きさの上限が低い場合は、`{ ...local(), maxFiles: 10_000 }` のように上書きしてください。

既定値の根拠は [Workers の上限](https://developers.cloudflare.com/workers/platform/limits/)と[静的アセットの制約](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)、[R2 の上限](https://developers.cloudflare.com/r2/platform/limits/)です。契約やアップロード方式によって上限が低い場合は、`{ ...objectStorage(), maxFile: 100 * 1024 ** 2 }` のように上書きしてください。ファイル枠は生成する 1 版分です。旧版や切替用のファイルを含む総数は配布側で管理します。

ビルド結果とプランナーの `limits` に適用値が入ります。往復時間が不明な場合は `null` にします。前方一致の範囲一覧を分割する判断には、個別の指定、置き場所の往復時間、仮定の 50 ms の順で使います。置き場所の性質は、その値によって判断が変わる規則と一緒に追加します。

## 作る

Node.js 24 で npm ci、npm run typecheck、npm test を実行します。Git 依存はアクセス権のあるコミットに固定し、prepare で dist を生成します。

ビルド用の設定は Node から読みます。Worker と共有する検索定義は上の例のように別ファイルに置きます。

```ts
// sdb.config.ts
import { fdl } from "static-db-builder/source/fdl"
import { indexes, destination, auxiliary } from "./search-spec.ts"

export default {
  source: fdl("https://example.org/items/"),
  schema: "main",
  table: "items",
  indexes,
  destination,
  outDir: "out",
  auxiliary,
}
```

### sdb build

`sdb.config.ts` があるディレクトリで実行します。Node.js 24 で読める TypeScript を使います。拡張子を省略した import などを使う場合はプロジェクトに `tsx` を入れてください。インストールされていれば自動的に読み込みます。

```sh
pnpm exec sdb build
```

設定の default export をそのまま `build(config)` に渡します。成功するとファイル数とバイト数を表示します。検査に失敗すると前の出力を残して異常終了します。アップロードは `sdb deploy` が行います。

既存のスクリプトからも同じ処理を呼べます。

```ts
import { build } from "static-db-builder/build"
import config from "./sdb.config.ts"

await build(config)
```

- `fdl(url)` は、データセットの既定のブランチの最新バージョンを読みます。`fdl(url, { version })` でバージョン ID かタグを指定すると、そのバージョンを読みます。`npm install -D @queria-io/fdl` で FDL.js を入れておきます。期限切れや取り下げの場合は処理を止めます。ビューが別のデータセットを参照している場合は、そのデータセットも読みます。版固定先の指定があれば、その版と一致する必要があります。手元の入力は `{ catalog: "./items.db", version: "local" }` でも指定できます。
- table は全索引に共有する入力表です。転置索引の文書数には文書 ID の異なり数を使います。別の表の行数を使う場合は documents に表名を指定します。既存の出力用の表は auxiliary に渡せます。
- 毎回、置き場所の上限と列の型を確認します。Workers 用は manifest を含めて 95,000 ファイル、各 25 MiB までです。出力ファイルの型とハッシュを読み、manifest に記録します。容量の増加率と分割の偏りで停止する処理はありません。
- 全行の照合と再現性の確認は SDB のテスト用 CI（`CI=true SDB_CI_REPRODUCE=1`）で行います。通常は 1 回生成します。ファイル枠による影響を測る場合に限り、下記の比較用出力も作ります。

### CSV と Parquet で同じ検索を使う

次の例はヘッダーが `id,title,category` の CSV 用です。ID の先頭ゼロを保持するため、CSV の列は既定ですべて文字列で読み、空欄は NULL として扱います。欠損を許す列は `nullable(text())` と宣言します。

```ts
// sdb.config.ts
import { table, text } from "static-db-builder"
import { contains, exact, parquet, prefix } from "static-db-builder/engine/parquet/client"
import { csv } from "static-db-builder/source/csv"
import { workersAssets } from "static-db-builder/host/workers-assets"

const items = table({ id: text(), title: text(), category: text() })
export default {
  source: csv("./items.csv"),
  indexes: { items: parquet(items, {
    byId: exact(items.id),
    suggest: prefix(items.title),
    search: contains(items.title, { filterBy: items.category }),
  }) },
  destination: {
    host: workersAssets(), path: "data", manifest: "manifest.json", pin: { bundled: true },
  },
  outDir: "./dist",
} as const
```

同じ3列が文字列の Parquet なら、入力元を `import { parquet as input } from "static-db-builder/source/parquet"` と `input("./items.parquet")` に替えます。数値や日付などは Parquet の型を保ちます。`sdb build` 後の呼び方は同じです。ブラウザでは索引と置き場所の宣言だけを共有し、ビルド用のインポートを含めません。

```ts
await db.items.byId("001")
await db.items.suggest("東京")
await db.items.search("地図", { where: { category: "案内" } })
```

- `csv("./items.csv", { types: { price: "BIGINT" } })` とすると、DuckDB が price だけを整数に変換します。検索の宣言には `price: bigint()` を使います。未指定の列は文字列のままです。指定は入力の全ファイルに適用され、列が見つからない場合や変換できない値がある場合は処理を止めます。
- 複数ファイルは `csv(["a.csv", "b.csv"])` の順に読みます。列名・順番・型が違えば止まります。複数表は `source: parquet({ items: "items.parquet", cities: "cities.parquet" })` と `table: "items"` を指定し、ほかの表を `auxiliary` や `documents` で使えます。
- ローカルファイルは取り込み中に変更しないでください。取り込んだ Parquet とファイル順を含む一覧を `.sdb/sources/` に保存し、一覧の SHA-256 を入力版にします。CSV は変換後の内容を使います。同じ内容は再利用しますが、索引は毎回生成します。
- 入力の写しには公開対象外の行も含まれます。`.sdb/` は Git と配布対象から除外してください。`csv(path, { snapshotDir: "../private-inputs" })` で保存先を変えられます。過去版を自動削除しません。
- 拡張する場合は `static-db-builder/build` の `SourcePlugin` を実装します。`snapshot` はビルドごとに1回呼ばれ、同じ接続で参照できる版固定済みの論理表を返します。削除や列名変更の適用は入力側の責務です。SQL を返すため信頼できるプラグインだけを使ってください。

### 版を自分で指定する既存の Parquet 入力

```ts
const source = { files: ["./part-b.parquet", "./part-a.parquet"], version: "v1" }
const indexes = {
  byLabel: exact<string, Item>("label", { key: q => q, accept: () => true }),
}
await build({ source, indexes, destination, outDir: "./dist" })
```

同じ列名・列順・型のファイルを配列順に読みます。パスは一つずつ指定します。空の配列と型の混在はエラーになります。`schema`、`table`、`documents`、`auxiliary` はカタログ入力用です。直接入力では `columns` を省略すると出力から型を記録します。想定する型との比較には `columns` を渡してください。

完全一致のキーは文字列です。他の列は DuckDB が Parquet として読み書きできる型のまま渡します。LIST などの入れ子も展開しません。同じキーでは先に指定したファイルの行から、ファイル内の順に返します。`order` を指定するとその並びを優先し、同順位なら入力順を保ちます。カタログでは読み出し時の順序が基準で、データの更新をまたぐ順序は保証しません。

### 検索を比較する場合

設定の `check` に `reference`、`inputs`、`answer` を書くと、指定した質問をビルド後の切り替え前に実行し、前回版と比べます。省略時と `false` のときは前回版に接続しません。既存の出力だけを再検査するには `pnpm exec sdb check` を実行します。`check` が未設定の場合、このコマンドは失敗します。

```ts
import { httpPublished } from "static-db-builder/build"

const check = {
  reference: httpPublished(
    new URL("https://example.org/_sdb/"), process.env.SDB_PUBLISHED_TOKEN ?? "", destination,
  ),
  inputs: ["checks/names.jsonl", "checks/branches.jsonl"],
  prepare: async (db) => ({ cities: await db.cities.all() }),
  answer: (db, q, { cities }) => resolve(db, cities, q),
}
```

`inputs` は質問を 1 行に 1 つ書いた JSON Lines のファイルです。各ファイルの先頭の質問は、全体とは別に読取量と回数も確認します。`answer` は質問から答えを返す関数で、SDB が前回版と今回の版のそれぞれでクライアントを作って渡します。読取量、取得の回数、段数は SDB が数えます。クライアントは質問ごとに作り直すので、キャッシュは質問をまたぎません。`prepare` は任意で、版ごとに 1 回だけ呼ばれ、計測しません。市区町村の一覧のように、どの質問でも使う値を読んでおくときに使います。`prepare` の結果はモジュールの変数に覚えず、返り値として `answer` に渡してください。前回版と今回の版が同じ値を共有すると、版の違いを比べられません。

複数の検索を組み合わせる `queries`を答えに使うときは、ビルドの設定にも `queries` を書きます。

httpPublished は HTTPS で manifest を一度読み、必要な区画だけ同じ ETag で取得します。配布側で Bearer 認証を行い、If-Match が異なれば 412、存在しない区画には同じ ETag を付けて 204 を返します。取得エラーでは停止します。初回だけ reference に null を渡すと候補を検索しますが、前回との比較はできません。

## 読む

`static-db-builder/build` はビルド時だけ使います。Worker は設定のうち検索宣言と置き場所を共有し、`static-db-builder/client` からクライアントを作ります。

```ts
import { createTableClient as createClient } from "static-db-builder/client"
import { indexes, auxiliary, destination } from "./search-spec.ts"

const db = await createClient({ indexes, auxiliary, destination }, { files })
const rows = await db.byLabel({ value: "sample", categories: new Set(["guide"]) })
const categories = await db.categories.all<{ category: string }>()
```

`files` は置き場所の相対パスを受け、ファイルの ArrayBuffer を返す関数です。空の区画なら null、通信エラーなら例外を返します。丸読みの Zstd 展開はプランナーが担当します。部分読みでは `range(path, offset, length)` を追加します。

クライアントは manifest を一度開き、検索の間はその版を使います。Worker では要求ごとに作ります。固定した版の manifest を使い回す場合は `loadManifest(destination, files)` の完了値を `manifest` として渡します。表の列情報はビルドで manifest に記録し、ファイルを読むときに照合します。TypeScript の行型と実データの一致は保証しません。前回版と列を比較するには検索比較を設定します。

### プランナーを差し替える

既定の設定で、プランナーがキーのハッシュ分割、グループの値をそのまま使う分割、キー順の行グループと範囲取得を扱います。変更する場合は同じ `planner` をビルドと読み手の両方に渡します。

```ts
import { readPlanner, type Planner } from "static-db-builder/client"

export const planner: Planner = {
  plan(indexes, auxiliary) {
    const tables = readPlanner.plan(indexes, auxiliary)
    const labels = tables.byLabel
    if (labels.kind === "hash") labels.buckets = 16
    return tables
  },
}
```

`planner.open` で読み先の決定、`planner.verify` で manifest との照合も差し替えられます。書き出しを変える場合はビルド側だけで `planner: { ...planner, write }` を設定します。既定の書き出しは `static-db-builder/build` の `defaultPlanner.write` です。現在の差し替え範囲は同じ表・manifest 契約を使う Parquet の配置です。
