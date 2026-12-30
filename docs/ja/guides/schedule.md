---
description: GitHub Actions を使い、データの取得・ビルド・公開を毎日や毎週自動で実行する手順。
sidebar:
  order: 12
---

# GitHub Actions での定期更新

元データが毎日・毎週更新される場合は、データ取得からビルド・公開までを自動化できます。このガイドでは GitHub Actions を例にしていますが、同じコマンドは他の CI サービスでも動作します。

## 始める前に

- `sdb.config.ts` の [`check`](check.md) に期待する検索結果を 1 件以上設定してください。不正なデータが取得された場合、公開前にワークフローが失敗して停止します。列の型が意図せず変わった場合もビルドが失敗し、公開中のデータはそのまま維持されます。
- `sdb.config.ts`、`src/sdb.generated.ts`、`package-lock.json` をコミットしておきます。

## サイトと一緒に公開する

[はじめに](../getting-started.md)で作成したサイトを毎週月曜に再ビルドし、GitHub Pages へ公開する例です。

1. 以下のワークフローを `.github/workflows/publish.yml` に保存します。
2. リポジトリ設定の **Pages** を開き、公開元を **GitHub Actions** に変更します。
3. サイトの URL が `https://<ユーザー名>.github.io/<リポジトリ名>/` になるため、`src/search.ts` に `from: import.meta.env.BASE_URL` を設定します。

```yaml
name: Publish
on:
  push:
    branches: [main]
  schedule:
    - cron: "17 3 * * 1" # 月曜 12:17（日本時間 / 03:17 UTC）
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

- `workflow_dispatch` を指定すると、Actions タブから手動でも実行できます。
- `curl` には必ず `--fail` を付けてください。未指定の場合、サーバーのエラーページがデータファイルとして保存されてしまいます。

## インデックスだけを更新する

インデックスを[クラウドストレージ](deploy.md#クラウドストレージに置く)に置いている場合は、アプリを再デプロイせずにデータだけを更新できます。次のワークフローを `.github/workflows/update-index.yml` に保存すると、Amazon S3 上のインデックスを毎日更新します。

```yaml
name: Update the index
on:
  schedule:
    - cron: "17 3 * * *" # 毎日 12:17（日本時間 / 03:17 UTC）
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

- `npx sdb versions prune --keep 3` はデプロイ後に古いバージョンを削除し、最新の 3 バージョンと現在使用中のバージョンだけを残します。
- `AWS_ROLE` には[リポジトリからの OIDC 利用を許可した](https://docs.github.com/ja/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) IAM ロールの ARN を設定します。他のサービスでは認証情報を [シークレット](https://docs.github.com/ja/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) に登録し、`env` で[クラウドストレージの環境変数](../reference/hosts.md#クラウドストレージ)へ渡してください。
- `concurrency` を設定しておくと、複数の実行が重複するのを防げます。
- 検索設定や列を変更した場合は、ローカルで `sdb build` を実行して `sdb.generated.ts` をコミットし、アプリもデプロイしてください。詳しくは[検索や列を変えたとき](deploy.md#検索や列を変えたとき)を参照してください。

## 実行が失敗したとき

ワークフローが失敗すると GitHub から通知メールが届きます。失敗したステップのログを確認し、エラーメッセージを[トラブルシューティング](troubleshooting.md)で検索してください。

| 原因 | 対処法 |
|---|---|
| 元データが不正 | 配布元の修正を待つか、`sdb build` の前にデータを補正するステップを追加する |
| 列の型変更が意図したもの | ローカルで `npx sdb build --update` を実行し、アプリの型チェックを行ってから `sdb.generated.ts` をコミットする |
| [使用中のバージョンとの比較](check.md#使用中のバージョンと比較する)で切り替えが止まった | `sdb versions list` でアップロードされたバージョンの `<id>` を確認し、`sdb versions compare <id>` で差分を検証する。問題がなければ `sdb versions deploy <id>` で切り替える |

誤ったデータを公開してしまった場合の対処は、インデックスの配信先によって異なります。

- **クラウドストレージ**: [前のバージョンにロールバック](deploy.md#ロールバック)してください。
- **サイトと一緒に公開している場合**: 元データを修正し、公開ワークフローを再実行してください。
