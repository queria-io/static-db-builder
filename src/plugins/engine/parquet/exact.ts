import { checkKey, invalid, withoutOptions, type KeyKind } from "../../../core/errors.js";
import { copyRow } from "../../../core/copy.js";
import type { PrepareContext } from "./prepare.js";
import type { Access, Match } from "./access.js";
import type { Read, open } from "./planner/reader.js";
import type { LogicalSchema, Column, Value, Row } from "../../../core/logical.js";
type Key<C extends Column<LogicalSchema>> = NonNullable<Value<C["logical"][C["name"]]>>;
export function exact<C extends Column<LogicalSchema> & { kind: "text" | "integer" | "bigint" }>(
  ref: C,
  options?: { order?: readonly string[] },
): ReturnType<typeof byColumn<Key<C>, Row<C["logical"]>>> & { logical: C["logical"] };
export function exact<Q, R>(
  key: string,
  o: Omit<Match<Q, R>, "order"> & { rows?: number; order?: readonly string[] },
): ReturnType<typeof keyed<Q, R>>;
export function exact<Q, R>(
  key: string | Column<LogicalSchema>,
  o?: Partial<Omit<Match<Q, R>, "order">> & { rows?: number; order?: readonly string[] },
) {
  if (typeof key === "string") return keyed(key, o as Parameters<typeof keyed<Q, R>>[1]);
  const kind = key.logical[key.name].kind as KeyKind;
  return { ...byColumn<Q, R>(key.name, kind, o?.order), logical: key.logical };
}

function byColumn<Q, R>(key: string, kind: KeyKind, order?: readonly string[]) {
  const index = keyed<Q, R>(key, { key: String, accept: () => true, order });
  return {
    ...index,
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const find = index.bind(db, name, read, stream);
      const search = withoutOptions(async (value: Q) => {
        checkKey(key, kind, value);
        return find(value);
      });
      return Object.assign(search, {
        /** Rows of several values. Each file is read once. */
        many: withoutOptions(async (values: readonly Q[]): Promise<R[]> => {
          if (!Array.isArray(values)) throw invalid("many() expects a list of values");
          for (const value of values) checkKey(key, kind, value);
          const keys = values.map(String).filter(Boolean);
          return (await db.getMany<R>(stream, name, keys)).map(copyRow);
        }),
      });
    },
  };
}

function keyed<Q, R>(
  key: string,
  o: Omit<Match<Q, R>, "order"> & { rows?: number; order?: readonly string[] },
) {
  return {
    prepare: (name: string, { rows }: PrepareContext) => ({ [name]: rows }),
    tables: (name: string): Record<string, Access> => ({
      [name]: {
        by: "key",
        key,
        rows: o.rows,
        order: o.order ?? [],
        stable: true,
      },
    }),
    // Many different keys may be looked up on one client, so prefer the reader that keeps nothing.
    bind(db: ReturnType<typeof open>, name: string, read: Read, stream: Read = read) {
      const lookup = this.lookup(db, name, stream);
      return (q: Q) => lookup(q, o.key(q));
    },
    lookup(db: ReturnType<typeof open>, name: string, read: Read) {
      return async (q: Q, value: string) =>
        value
          ? (await db.get<R>(read, name, value)).filter((r) => o.accept(q, r)).map(copyRow)
          : [];
    },
  };
}
