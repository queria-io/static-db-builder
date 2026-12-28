---
description: GitHub Actions で、データのダウンロードから公開までを毎週や毎日、自動で実行する手順。
sidebar:
  order: 10
---

# GitHub Actions での定期更新

元のデータが毎日や毎月変わるときは、ダウンロード、ビルド、公開を自動で実行できます。このガイドでは GitHub Actions を使います。ほかの CI サービスでも、同じコマンドを使えます。

## 始める前に

- `sdb.config.ts` の [`check`](check.md) に、期待する検索結果を 1 つ以上書きます。間違ったデータが届いたときに、公開する前に止まります。列の型が変わったときも、ビルドが止まります。止まっている間、公開中のデータは変わりません。
- `sdb.config.ts`、`src/sdb.generated.ts`、`package-lock.json` をコミットします。

## サイトと一緒に公開する

[はじめに](../getting-started.md)で作ったページを、毎週月曜に更新して GitHub Pages で公開する例です。

1. 次の内容を `.github/workflows/publish.yml` に保存します。
2. リポジトリの設定の Pages で、公開元を GitHub Actions にします。
3. `src/search.ts` に `from: import.meta.env.BASE_URL` と書きます。サイトのアドレスが `https://<ユーザー名>.github.io/<リポジトリ名>/` になるためです。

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

- `workflow_dispatch` を書いておくと、Actions のページのボタンからも実行できます。
- `curl` には `--fail` を付けてください。付けないと、サーバーがエラーを返したときに、エラーのページをデータとして保存します。

## インデックスだけを更新する

インデックスを[クラウドのストレージ](deploy.md#クラウドのストレージに置く)に置いている場合は、アプリをデプロイせずに、データだけを更新できます。Amazon S3 を毎日更新する例です。`.github/workflows/update-index.yml` に保存します。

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

- `AWS_ROLE` には、[リポジトリからの利用を許可した](https://docs.github.com/ja/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) IAM ロールの ARN を入れます。ほかのサービスでは、認証情報を [secret](https://docs.github.com/ja/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) に入れ、`env` で[環境変数](../reference/hosts.md#クラウドのストレージ)に渡します。
- `concurrency` は、2 つの実行が重ならないようにする設定です。
- 検索や列を変えたときは、手元で `sdb build` を実行し、`sdb.generated.ts` をコミットして、アプリもデプロイします。[検索や列を変えたとき](deploy.md#検索や列を変えたとき)

## 実行が失敗したとき

失敗すると、GitHub からメールが届きます。止まったステップのログを読み、エラーの文を[トラブルシューティング](../troubleshooting.md)で検索してください。

| 原因 | 直し方 |
|---|---|
| データが間違っている | 配布元で直るのを待つ。または、ビルドの前にデータを直すステップを追加する |
| 列の型が変わり、新しい型が正しい | 手元で `npx sdb build --update` を実行し、アプリを確認してから `sdb.generated.ts` をコミットする |
| [使用中のバージョンとの比較](check.md#使用中のバージョンと比較する)で、切り替わらなかった | `sdb versions compare <id>` で変わった結果を確認する。問題がなければ `sdb versions deploy <id>` を実行する |

間違ったデータを公開してしまったときの対処は、インデックスを置いた場所によって違います。

- クラウドのストレージ: [前のバージョンに戻します](deploy.md#アップロードと切り替えを分ける)。
- サイトと一緒に公開している場合: データを直して、もう一度公開します。

## 実行時刻の注意

- `cron` の時刻は UTC です。
- GitHub が混んでいると、開始が遅れます。毎時 0 分は混みやすいので、ほかの分にしてください。
- 公開リポジトリで 60 日間活動がないと、GitHub は定期実行を止めます。Actions のページで、もう一度有効にできます。
