---
description: GitHub Actions で、インデックスを定期的に作り直して公開する手順。
sidebar:
  order: 12
---

# データを定期的に更新する

元データが毎日や毎月変わるときは、ダウンロード、インデックスのビルド、公開を定期的に実行するジョブを作ります。このガイドでは GitHub Actions を使います。ほかの CI サービスでも、同じコマンドを使えます。

途中で失敗するとジョブが止まり、公開中のデータはそのまま残ります。`sdb build` は、列の型が変わったときや、[`check`](check.md) に書いた検索の結果が期待と違うときに失敗します。このとき、新しいデータは公開されません。自動で更新する前に、期待する結果を 1 つ以上書いてください。

`sdb.config.ts`、`src/sdb.generated.ts`、`package-lock.json` をコミットします。ジョブは、新しいデータを `sdb.generated.ts` にある列の型と比較します。

## サイトと一緒に公開する

次のワークフローは、[はじめに](../getting-started.md)で作ったページを、GitHub Pages で毎週月曜に更新します。`.github/workflows/publish.yml` に保存します。リポジトリの設定の Pages で、公開元を GitHub Actions にします。

```yaml
name: Publish
on:
  push:
    branches: [main]
  schedule:
    - cron: "17 3 * * 1" # 月曜 12:17（日本時間）
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: publish

jobs:
  publish:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: curl --fail --location --output moma.csv https://media.githubusercontent.com/media/MuseumofModernArt/collection/main/Artworks.csv
      - run: npx sdb build
      - run: npx vite build --base=/${{ github.event.repository.name }}/
      - uses: actions/upload-pages-artifact@v5
        with:
          path: dist
      - id: deployment
        uses: actions/deploy-pages@v5
```

- サイトのアドレスは `https://<ユーザー名>.github.io/<リポジトリ名>/` なので、`src/search.ts` には `httpFiles(import.meta.env.BASE_URL)` と書きます。Vite が `--base` の値に置き換えます。
- `--fail` を付けると、サーバーがエラーを返したときに `curl` がジョブを止めます。付けないと、エラーのページをデータとして保存します。
- `workflow_dispatch` があると、Actions のページのボタンからいつでも実行できます。

## インデックスだけを更新する

インデックスを[クラウドのストレージ](deploy.md#クラウドのストレージに置く)に置いているときは、ジョブで `sdb deploy` を実行します。アプリのビルドとデプロイは必要ありません。次の例は Amazon S3 を使います。`.github/workflows/update-index.yml` に保存します。

```yaml
name: Update the index
on:
  schedule:
    - cron: "17 3 * * *" # 毎日 12:17（日本時間）
  workflow_dispatch:

permissions:
  contents: read
  id-token: write

concurrency:
  group: update-index

jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: ${{ vars.AWS_ROLE }}
          aws-region: ap-northeast-1
      - run: curl --fail --location --output items.csv https://example.com/items.csv
      - run: npx sdb deploy
      - run: npx sdb versions prune --keep 3
```

- `configure-aws-credentials` は、`s3()` が読む[環境変数](../reference/hosts.md#クラウドのストレージ)を設定します。`AWS_ROLE` は、[リポジトリを信頼する](https://docs.github.com/ja/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) IAM ロールの ARN です。ほかのサービスでは、認証情報を [secret](https://docs.github.com/ja/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) に入れて `env` で渡します。
- `concurrency` は、2 つの実行が同時にデプロイしたり、バージョンを削除したりするのを防ぎます。
- 検索や列を変えたときは、ローカルで `sdb build` を実行して `sdb.generated.ts` をコミットし、アプリもデプロイします。[検索や列を変えたとき](deploy.md#検索や列を変えたとき)を参照してください。

## 実行が失敗したとき

定期実行が失敗すると、GitHub からメールが届きます。止まったステップのログを読み、エラーを[困ったとき](../troubleshooting.md)で調べます。

- データが間違っているときは、配布元で直るのを待つか、ビルドの前のステップで直します。
- 列の型が変わり、新しい型が正しいときは、ローカルで `npx sdb build --update` を実行し、アプリを確認してから `sdb.generated.ts` をコミットします。
- [使用中のバージョンとの比較](check.md#使用中のバージョンと比較する)で `sdb deploy` が切り替えなかったときは、変わった答えを `sdb versions compare <id>` で確認します。問題がなければ `sdb versions deploy <id>` を実行します。
- 間違ったデータをクラウドのストレージに公開したときは、`sdb versions list` と `sdb versions deploy <id>` で前のバージョンに戻します。

## スケジュールの注意

- `cron` の時刻は UTC です。GitHub が混んでいると、開始が遅れることがあります。毎時 0 分は混みやすいので、ほかの分を選びます。
- 公開リポジトリで 60 日間活動がないと、GitHub は定期実行を止めます。Actions のページで、もう一度有効にできます。
