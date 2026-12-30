---
description: Search 160,000 artworks in the browser without a database server.
sidebar:
  order: 2
---

# Demo

Browse the [MoMA collection](https://github.com/MuseumofModernArt/collection) 20 artworks at a time. Choose a department or enter at least two characters of a title, such as `water lilies` or `chair`.

<iframe src="/demo/" title="Search artworks" loading="lazy" style="width: 100%; height: 480px; border: 0"></iframe>

When you browse, SDB looks up a page by department and page number. A title search stops reading as soon as it finds a match for the next page. The total appears when you reach the last page. The demo shows the file count and bytes read below the search box.

[Open standalone demo](https://sdb.staticdatabase.org/demo/) / [View source](https://github.com/udus122/static-db-builder/tree/main/site/demo)
