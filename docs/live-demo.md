---
description: Search 160,000 artworks in the browser without a database server.
sidebar:
  order: 2
---

# Demo

Browse the [MoMA collection](https://github.com/MuseumofModernArt/collection) 20 artworks at a time. Choose a department or enter at least two characters of a title, such as `water lilies` or `chair`.

<iframe src="/demo/" title="Search artworks" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

When you browse, SDB uses the department and page number to fetch the index files for that page. A title search retrieves all matches once, then the browser paginates them. The demo shows the file count and bytes read below the search box.

[Open standalone demo](https://sdb.staticdatabase.org/demo/) / [View source](https://github.com/udus122/static-db-builder/tree/main/site/demo)
