import {
  DuckDBScalarFunction,
  VARCHAR,
  INTEGER,
  BIGINT,
  type DuckDBConnection,
} from "@duckdb/node-api";
import { hash } from "./layout.js";
export function register(db: DuckDBConnection) {
  const dedicated = new Map<string, number>();
  const lookup = (key: string | bigint, n: number) => dedicated.get(String(key)) ?? hash(key, n);
  for (const [name, rule] of Object.entries({ hash, lookup, integer: lookup })) {
    const numeric = name === "integer";
    db.registerScalarFunction(
      DuckDBScalarFunction.create({
        name: "sdb_" + name,
        parameterTypes: [numeric ? BIGINT : VARCHAR, INTEGER],
        returnType: INTEGER,
        mainFunction: (_, input, out) => {
          const keys = input.getColumnVector(0),
            counts = input.getColumnVector(1);
          for (let i = 0; i < input.rowCount; i++)
            out.setItem(i, rule(keys.getItem(i) as string | bigint, Number(counts.getItem(i))));
          out.flush();
        },
      }),
    );
  }
  return dedicated;
}
