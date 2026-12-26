---
description: Rebuild and publish the index on a schedule with GitHub Actions.
sidebar:
  order: 12
---

# Update the data on a schedule

When the source data changes every day or every month, let a scheduled job download it, build the index, and publish it. This guide uses GitHub Actions. The same commands work in any CI service.

If a step fails, the job stops and visitors keep the data they have now. `sdb build` fails when the type of a column changes or a search in [`check`](check.md) does not return what you expect, so a broken download is not published. Write at least one expected result before you automate the update.

Commit `sdb.config.ts`, `src/sdb.generated.ts`, and `package-lock.json`. The job compares the new data with the column types in `sdb.generated.ts`.

## Publish with your site

This workflow updates the page from [Getting started](../getting-started.md) on GitHub Pages every Monday. Save it as `.github/workflows/publish.yml`. In the repository settings, open Pages and set the source to GitHub Actions.

```yaml
name: Publish
on:
  push:
    branches: [main]
  schedule:
    - cron: "17 3 * * 1" # Mondays at 03:17 UTC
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

- The address of the site is `https://<user>.github.io/<repository>/`, so write `httpFiles(import.meta.env.BASE_URL)` in `src/search.ts`. Vite replaces it with the value of `--base`.
- `--fail` makes `curl` stop the job when the server returns an error, instead of saving the error page as the data.
- `workflow_dispatch` adds a button to the Actions page, so you can run the job at any time.

## Update only the index

When the index is in [cloud storage](deploy.md#use-cloud-storage), the job runs `sdb deploy` and does not build or deploy the app. This example uses Amazon S3. Save it as `.github/workflows/update-index.yml`.

```yaml
name: Update the index
on:
  schedule:
    - cron: "17 3 * * *" # every day at 03:17 UTC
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

- `configure-aws-credentials` sets the [environment variables](../reference/hosts.md#cloud-storage) that `s3()` reads. `AWS_ROLE` is the ARN of an IAM role that [trusts your repository](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws). For other services, store the credentials as [secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) and pass them in `env`.
- `concurrency` keeps two runs from deploying or deleting versions at the same time.
- After you change searches or columns, run `sdb build` on your machine, commit `sdb.generated.ts`, and deploy the app as well. See [When you change searches or columns](deploy.md#when-you-change-searches-or-columns).

## When a run fails

GitHub sends an email when a scheduled run fails. Read the log of the step that stopped, and find the error in [Troubleshooting](../troubleshooting.md).

- If the data is wrong, wait for the source to be fixed, or correct the data in a step before the build.
- If a column type changed and the new type is right, run `npx sdb build --update` on your machine, check the app, and commit `sdb.generated.ts`.
- If `sdb deploy` did not switch because of a [comparison with the version in use](check.md#compare-with-the-version-in-use), check the changed answers with `sdb versions compare <id>`. If they are right, run `sdb versions deploy <id>`.
- If wrong data was published to cloud storage, go back with `sdb versions list` and `sdb versions deploy <id>`.

## Notes on schedules

- The times in `cron` are in UTC. Runs can start late when GitHub is busy, which is common at the start of an hour, so choose another minute.
- GitHub stops the schedules of a public repository after 60 days without activity in the repository. You can turn the workflow on again on the Actions page.
