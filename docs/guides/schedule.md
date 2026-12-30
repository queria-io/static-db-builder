---
description: Automate downloading data, building the index, and publishing updates on a schedule with GitHub Actions.
sidebar:
  label: Scheduled updates
  order: 12
---

# Scheduled updates with GitHub Actions

When your source data changes daily or weekly, you can automate downloading, building, and publishing the index. This guide uses GitHub Actions, though the same commands work in any CI service.

## Before you start

- Configure at least one assertion in [`check`](check.md) inside `sdb.config.ts`. If malformed data arrives or a column type changes unexpectedly, the workflow fails before publishing and the live index remains intact.
- Commit `sdb.config.ts`, `src/sdb.generated.ts`, and `package-lock.json`.

## Publish with your site

This workflow rebuilds the site from [Getting started](../getting-started.md) every Monday and publishes it to GitHub Pages.

1. Save the workflow below as `.github/workflows/publish.yml`.
2. In your repository settings, open **Pages** and set the source to **GitHub Actions**.
3. Pass `from: import.meta.env.BASE_URL` in `src/search.ts` so the client resolves paths under `https://<user>.github.io/<repository>/`.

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

- `workflow_dispatch` lets you trigger a run manually from the Actions tab.
- Always pass `--fail` to `curl` so HTTP error responses fail the step instead of being saved as your data file.

## Update only the index

When the index is hosted in [cloud storage](deploy.md#use-cloud-storage), you can refresh the data without redeploying your app. Save the following workflow as `.github/workflows/update-index.yml` to update an Amazon S3 bucket daily:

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

- `npx sdb versions prune --keep 3` cleans up old versions after each deploy, keeping the three newest versions plus the live version.
- Set `AWS_ROLE` to the ARN of an IAM role configured for [GitHub Actions OIDC](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws). For other providers, store credentials as [repository secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) and pass them via `env` using the [cloud storage environment variables](../reference/hosts.md#cloud-storage).
- `concurrency` prevents overlapping runs from colliding.
- When you modify search settings or columns, run `sdb build` locally, commit `sdb.generated.ts`, and redeploy your app as well. See [When you change searches or columns](deploy.md#when-you-change-searches-or-columns).

## When a run fails

GitHub notifies you by email when a workflow fails. Check the failing step's log and search for the error message in [Troubleshooting](troubleshooting.md).

| Cause | What to do |
|---|---|
| Malformed source data | Wait for the upstream source to be fixed, or add a preprocessing step before `sdb build` |
| Intended column type change | Run `npx sdb build --update` locally, type-check the app, and commit `sdb.generated.ts` |
| Blocked switch during [live version comparison](check.md#compare-with-the-version-in-use) | Find the uploaded version `<id>` with `sdb versions list`, inspect differences with `sdb versions compare <id>`, and run `sdb versions deploy <id>` if the changes look right |

If bad data was already published:

- **Cloud storage**: [Roll back to an earlier version](deploy.md#rollback).
- **Published with your site**: Fix the source data and re-run the publish workflow.
