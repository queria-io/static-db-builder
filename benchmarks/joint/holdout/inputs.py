"""Convert public CSV sources to the benchmark row format."""
import csv
import io
import json
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[3] / ".sdb/hold"


def save(name, rows):
    with (root / (name + ".json")).open("x") as out:
        json.dump(list(rows), out, ensure_ascii=False)


with zipfile.ZipFile(root / "jp.zip") as z, z.open("JIGYOSYO.CSV") as f:
    records = csv.reader(io.TextIOWrapper(f, encoding="cp932"))
    save("jp", ({"title": "".join(r[3:7])} for r in records))

fields = ["authors", "original_publication_year", "language_code", "isbn",
          "average_rating", "ratings_count", "book_id"]
with (root / "books.csv").open(encoding="utf-8") as f:
    save("books", ({"title": r["title"], "more": [r[k] for k in fields]}
                   for r in csv.DictReader(f)))

with (root / "airports.csv").open(encoding="utf-8") as f:
    save("airports", ({"title": r[1], "category": r[3]} for r in csv.reader(f)))
