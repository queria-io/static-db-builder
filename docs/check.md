# 検索結果の検査

次の設定は id、title、body、kind が文字列の記事 CSV を使います。期待する ID と検索語は記事に合わせてください。

```ts
import assert from "node:assert/strict";
import { defineConfig } from "static-db-builder/config";
import { csv } from "static-db-builder/sources/csv";
import { exact } from "static-db-builder/search/parquet";
import { pagefind } from "static-db-builder/search/pagefind";
import type { Database, Rows } from "./src/sdb.generated.ts";

export default defineConfig<Rows>({
  source: csv("./articles.csv"),
  indexes: {
    articles: {
      byId: exact("id"),
      search: pagefind({
        fields: ["title", "body"],
        select: ["id", "title"],
        filterBy: ["kind"],
        language: "ja",
      }),
    },
  },
  check: {
    async expect(db: Database) {
      const hits = await db.articles.search("静的データベース", { limit: 1 });
      assert.deepEqual(hits.map(hit => hit.row.id), ["/blog/introducing-udus-dev"]);
      const [article] = await db.articles.byId(hits[0].row.id);
      assert.equal(article.title, hits[0].row.title);
    },
  },
});
```

初回は先に `sdb build` を実行します。生成した Database 型から検索の引数と返却列が決まります。型検査は別途 tsc で行います。アプリ側の生成コードには検査用の検索語や assert は入りません。

- `sdb build` は書き出した候補に対して expect を一度実行します。例外、Promise の拒否、false で切り替えを止めます。非同期の検索は必ず await してください。
- `sdb check` は手元の既存の出力を検査します。元データの取得や索引の生成は行いません。
- expect だけなら JSON Lines、比較元、ブラウザは不要です。検査するのは書いた条件だけです。ブラウザでの資材の配信や読み込みは確認しません。
- 前回版との比較や読取予算も検査する場合、同じ check に inputs、reference、answer を追加します。比較が通った後に別のクライアントで expect を実行します。expect の読み取りは計測に含めません。

```ts
check: {
  inputs: ["queries.jsonl"],
  reference: null, // 初回。以降は比較先を指定
  async answer(db: Database, q: unknown) {
    assert.ok(typeof q === "string")
    return db.articles.search(q, { limit: 3 })
  },
  async expect(db: Database) {
    assert.equal((await db.articles.byId("/maps")).length, 1)
  },
}
```

この例では JSON Lines の各行に `"地図"` のような JSON 文字列を置きます。
