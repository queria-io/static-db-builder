---
description: Use GitHub Actions to download the data, build the index, and publish it every week or every day.
sidebar:
  label: Scheduled updates
  order: 10
---

# Scheduled updates with GitHub Actions

When the source data changes every day or every month, you can run the download, the build, and the publishing automatically. This guide uses GitHub Actions. The same commands work in other CI services.

## Before you start

- Write at least one expected search result in [`check`](check.md) in `sdb.config.ts`. When wrong data arrives, the job stops before it is published. The build also stops when the type of a column changes. The published data stays as it is.
- Commit `sdb.config.ts`, `src/sdb.generated.ts`, and `package-lock.json`.

## Publish with your site

This example updates the page from [Getting started](../getting-started.md) every Monday and publishes it on GitHub Pages.

1. Save the following as `.github/workflows/publish.yml`.
2. In the repository settings, open Pages and set the source to GitHub Actions.
3. Write `from: import.meta.env.BASE_URL` in `src/search.ts`, because the address of the site is `https://<user>.github.io/<repository>/`.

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

- `workflow_dispatch` adds a button on the Actions page that runs the job.
- Always pass `--fail` to `curl`. Without it, an error page from the server is saved as the data.

## Update only the index

When the index is in [cloud storage](deploy.md#use-cloud-storage), you can update the data without deploying the app. This example updates Amazon S3 every day. Save it as `.github/workflows/update-index.yml`.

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

- Set `AWS_ROLE` to the ARN of an IAM role that [allows your repository to use it](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws). For other services, store the credentials as [secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets), and pass them to the [environment variables](../reference/hosts.md#cloud-storage) with `env`.
- `concurrency` keeps two runs from overlapping.
- When you change searches or columns, run `sdb build` on your machine, commit `sdb.generated.ts`, and deploy the app too. See [When you change searches or columns](deploy.md#when-you-change-searches-or-columns).

## When a run fails

GitHub sends you an email. Read the log of the step that stopped, and search for the error in [Troubleshooting](../troubleshooting.md).

| Cause | What to do |
|---|---|
| The data is wrong | Wait for the source to be fixed, or add a step that corrects the data before the build |
| The type of a column changed, and the new type is right | Run `npx sdb build --update` on your machine, check the app, and commit `sdb.generated.ts` |
| SDB did not switch after a [comparison with the version in use](check.md#compare-with-the-version-in-use) | Check the changed results with `sdb versions compare <id>`. If they are right, run `sdb versions deploy <id>` |

If you published wrong data, what to do depends on where the index is.

- In cloud storage: [go back to an earlier version](deploy.md#upload-and-switch-separately).
- Published with the site: correct the data, and publish again.

## Notes on run times

- The times in `cron` are in UTC.
- Runs start late when GitHub is busy. The start of an hour is often busy, so choose another minute.
- GitHub stops the schedules of a public repository after 60 days without activity. You can turn them on again on the Actions page.
