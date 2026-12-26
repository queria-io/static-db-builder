import { SdbError, checkOptions, invalid } from "../../../core/errors.js";
import { separate, type SeparateFiles, type SeparateOutput } from "../../../core/engine.js";
import { schemaKey, type LogicalSchema, type Table } from "../../../core/logical.js";
import { writeDatabase } from "#sdb-sqlite-build";

const engine = separate("sqlite");

/** The table name in the SQLite file and the columns of each index. */
export type Stored = { table: string; indexes: readonly (readonly string[])[] };
export type Layout = { bytes: number };
export type SqlValue = string | number | bigint | Uint8Array | null;
export type SqlOptions = {
  /** The most bytes that the statement may read. Default 4 MiB. Add an index when a query needs more. */
  maxReadBytes?: number;
};
export type Sql = <R = Record<string, SqlValue>>(
  query: string,
  params?: readonly SqlValue[],
  options?: SqlOptions,
) => Promise<R[]>;

const isValue = (value: unknown): value is SqlValue =>
  value === null ||
  ["string", "number", "bigint"].includes(typeof value) ||
  value instanceof Uint8Array;

/** Bytes read at a time. SQLite asks for one page of 4 KiB, and its neighbors are often next. */
const chunkBytes = 16 * 1024;
/** The most chunks fetched in one read when a query reads the file in order. */
const maxAhead = 8;
/** The most bytes of the file that stay in memory. The parts read first are dropped first. */
const cacheBytes = 32 * 1024 * 1024;
const defaultReadBytes = 4 * 1024 * 1024;
/** SQLITE_CORRUPT and SQLITE_NOTADB. The bytes are not the file that sdb build wrote. */
const broken = [11, 26];

let supplied: WebAssembly.Module | BufferSource | undefined;
/**
 * Passes SQLite's WebAssembly, "@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm", before the first
 * query. Browsers fetch that file by themselves when the bundler serves it. Pass the bytes of the
 * file in Node.js, and the imported module in runtimes that cannot compile WebAssembly from bytes,
 * such as Cloudflare Workers.
 */
export function useWasm(wasm: WebAssembly.Module | BufferSource) {
  supplied = wasm;
}

// The declarations of the package cover its API loosely, and the engine uses a small part of it.
type Api = {
  vfs_register(vfs: object, makeDefault: boolean): number;
  open_v2(name: string, flags: number, vfs: string): Promise<number>;
  statements(db: number, sql: string): AsyncIterable<number>;
  bind_parameter_count(statement: number): number;
  bind_collection(stmt: number, params: readonly SqlValue[]): number;
  column_names(stmt: number): string[];
  column(stmt: number, index: number): SqlValue;
  step(stmt: number): Promise<number>;
  close(db: number): Promise<number>;
};

type Reader = {
  read(offset: number, length: number): Promise<Uint8Array>;
  bytes: number;
  failed?: unknown;
};

async function runtime() {
  const [{ default: factory }, SQLite, { FacadeVFS }] = await Promise.all([
    import("@journeyapps/wa-sqlite/dist/wa-sqlite-async.mjs"),
    import("@journeyapps/wa-sqlite"),
    import("@journeyapps/wa-sqlite/src/FacadeVFS.js"),
  ]);
  // Compiled here, because the package leaves an unhandled rejection when it cannot load the file,
  // and that stops Node.js.
  if (!supplied && typeof window === "undefined" && globalThis.process?.versions?.node)
    throw Error("Node.js cannot fetch the file");
  const wasm = supplied && !(supplied instanceof WebAssembly.Module) ? await WebAssembly.compile(supplied) : supplied;
  const module = await new Promise<object>((resolve, reject) => {
    const instantiateWasm = (
      imports: WebAssembly.Imports,
      done: (instance: WebAssembly.Instance) => void,
    ) => {
      WebAssembly.instantiate(wasm!, imports).then(done).catch(reject);
      return {};
    };
    factory(wasm && { instantiateWasm }).then(resolve, reject);
  });
  const api = SQLite.Factory(module) as unknown as Api;
  const files = new Map<string, Reader>();
  const ok = SQLite.SQLITE_OK;

  /** Read-only files that answer SQLite's reads from parts of a file on the host. */
  class RangeVFS extends FacadeVFS {
    #open = new Map<number, Reader>();
    jOpen(name: string | null, id: number, _flags: number, out: DataView) {
      const reader = name === null ? undefined : files.get(name.replace(/^\//, ""));
      if (!reader) return SQLite.SQLITE_CANTOPEN;
      this.#open.set(id, reader);
      out.setInt32(0, SQLite.SQLITE_OPEN_READONLY, true);
      return ok;
    }
    jClose(id: number) {
      this.#open.delete(id);
      return ok;
    }
    jAccess(_name: string, _flags: number, out: DataView) {
      out.setInt32(0, 0, true);
      return ok;
    }
    jFileSize(id: number, out: DataView) {
      out.setBigInt64(0, BigInt(this.#open.get(id)!.bytes), true);
      return ok;
    }
    jLock() {
      return ok;
    }
    jUnlock() {
      return ok;
    }
    jCheckReservedLock(_id: number, out: DataView) {
      out.setInt32(0, 0, true);
      return ok;
    }
    jDeviceCharacteristics() {
      return SQLite.SQLITE_IOCAP_IMMUTABLE;
    }
    async jRead(id: number, data: Uint8Array, offset: number) {
      const reader = this.#open.get(id)!;
      const length = Math.min(data.length, Math.max(0, reader.bytes - offset));
      try {
        data.set(await reader.read(offset, length));
      } catch (error) {
        // SQLite reports only a code, so the query picks the cause up from the reader.
        reader.failed = error;
        return SQLite.SQLITE_IOERR;
      }
      if (length === data.length) return ok;
      data.fill(0, length);
      return SQLite.SQLITE_IOERR_SHORT_READ;
    }
  }
  api.vfs_register(new RangeVFS("sdb-range", module), false);
  return { api, files, SQLite };
}

let runtimeOnce: ReturnType<typeof runtime> | undefined;
/** Fails with an error of the setup, not of the query. The next query tries again. */
const start = () =>
  runtime().catch((error: unknown) => {
    runtimeOnce = undefined;
    const reason = error instanceof Error ? error.message : String(error);
    throw new SdbError(
      "SDB_READ_FAILED",
      `Could not load SQLite's WebAssembly: ${reason}. Pass it to useWasm() of static-db-builder/engine/sqlite/client before the first query.`,
    );
  });
let opened = 0;
// Every table and client shares one SQLite runtime, which runs one statement at a time.
let queue: Promise<unknown> = Promise.resolve();

type State = {
  /** Parts of the file that were read, oldest first. */
  chunks: Map<number, Uint8Array>;
  /** The chunk that SQLite asked for last, and how many chunks in a row it has asked for in order. */
  asked: number;
  run: number;
  // One statement runs at a time, so the count of the statement in progress is enough.
  budget: { left: number; limit: number };
  range: NonNullable<SeparateFiles["range"]>;
  reader: Reader;
  connection?: Promise<{ api: Api; db: number; row: number; close(): Promise<void> }>;
};

function open(table: string, { range, layout, remember }: SeparateFiles): Sql {
  if (!range) throw invalid("The sqlite engine reads parts of a file. Pass range to createClient");
  const { bytes } = (layout ?? {}) as Partial<Layout>;
  if (!Number.isSafeInteger(bytes)) throw Error("Missing sqlite layout " + table);
  const total = Math.ceil(bytes! / chunkBytes);

  const chunk = async (state: State, n: number) => {
    if (n !== state.asked) state.run = n === state.asked + 1 ? state.run + 1 : 1;
    state.asked = n;
    const found = state.chunks.get(n);
    if (found) return found;
    // Pages read in order, as in a scan of an index, are fetched several at a time. Two chunks in
    // a row are often a coincidence when rows are far apart, so a longer run is what widens a read.
    const ahead = Math.min(Math.max(1, state.run - 2), maxAhead);
    const fits = Math.max(1, Math.floor(state.budget.left / chunkBytes));
    let count = 1;
    while (count < Math.min(ahead, fits) && n + count < total && !state.chunks.has(n + count)) count++;
    const length = Math.min(count * chunkBytes, bytes! - n * chunkBytes);
    state.budget.left -= length;
    if (state.budget.left < 0)
      throw invalid(
        `The query read more than ${state.budget.limit} bytes of ${table}. Add an index for its conditions, or raise maxReadBytes`,
      );
    const data = new Uint8Array(await state.range("data.sqlite", n * chunkBytes, length));
    if (data.byteLength !== length) throw new SdbError("SDB_READ_FAILED", "Short sqlite range " + table);
    for (let i = 0; i < count; i++)
      state.chunks.set(n + i, data.subarray(i * chunkBytes, (i + 1) * chunkBytes));
    for (const oldest of state.chunks.keys()) {
      if (state.chunks.size * chunkBytes <= cacheBytes || oldest === n) break;
      state.chunks.delete(oldest);
    }
    return data.subarray(0, chunkBytes);
  };

  // Clients of one version share the file and what was read of it when createClient gets memory.
  const shared = remember("sqlite", async () => {
    const state: State = {
      chunks: new Map(),
      asked: -2,
      run: 0,
      budget: { left: 0, limit: 0 },
      range,
      reader: {
        bytes: bytes!,
        async read(offset, length) {
          const out = new Uint8Array(length);
          for (let done = 0; done < length; ) {
            const n = Math.floor((offset + done) / chunkBytes);
            const data = await chunk(state, n);
            const part = data.subarray(offset + done - n * chunkBytes).subarray(0, length - done);
            out.set(part, done);
            done += part.length;
          }
          return out;
        },
      },
    };
    return state;
  });
  const connect = (state: State) =>
    (state.connection ??= (async () => {
      const { api, files, SQLite } = await (runtimeOnce ??= start());
      const name = `sdb-${opened++}-${table}`;
      files.set(name, state.reader);
      state.budget = { left: defaultReadBytes, limit: defaultReadBytes };
      const db = await api.open_v2(name, SQLite.SQLITE_OPEN_READONLY, "sdb-range");
      const close = async () => {
        await api.close(db).catch(() => undefined);
        files.delete(name);
      };
      return { api, db, row: SQLite.SQLITE_ROW, close };
    })());
  return async (query, params = [], options = {}) => {
    if (typeof query !== "string") throw invalid("The search expects SQL as a string");
    checkOptions(options, ["maxReadBytes"]);
    const { maxReadBytes = defaultReadBytes } = options;
    if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes < 1)
      throw invalid("maxReadBytes must be a positive integer");
    // SQLite reads a value that was not bound as NULL, and the query then finds nothing.
    if (!Array.isArray(params) || !params.every(isValue))
      throw invalid("The values must be an array of string, number, bigint, Uint8Array or null");
    const run = async () => {
      const state = await shared;
      // The functions of the newest client read for it, so a request never waits on another's.
      state.range = range;
      // SQLite reports only a code, so the error of the read that failed is kept on the reader.
      const cause = async (error: unknown) => {
        const { failed } = state.reader;
        state.reader.failed = undefined;
        if (failed || error instanceof SdbError) return failed ?? error;
        if (broken.includes((error as { code?: number }).code!)) {
          // Read again by the next query, from the server instead of from memory.
          const connection = await state.connection;
          state.connection = undefined;
          state.chunks.clear();
          await connection?.close();
          return new SdbError(
            "SDB_READ_FAILED",
            `The content of data.sqlite of ${table} is not a file of the index: ${(error as Error).message}`,
          );
        }
        return invalid(`sqlite: ${error instanceof Error ? error.message : String(error)}`);
      };
      const { api, db, row } = await connect(state).catch(async (error: unknown) => {
        // A file that failed to open is opened again by the next query.
        state.connection = undefined;
        throw await cause(error);
      });
      state.budget = { left: maxReadBytes, limit: maxReadBytes };
      const rows: Record<string, SqlValue>[] = [];
      try {
        for await (const statement of api.statements(db, query)) {
          const wanted = api.bind_parameter_count(statement);
          if (wanted > params.length)
            throw invalid(`The query has ${wanted} parameters, but ${params.length} values`);
          api.bind_collection(statement, params);
          const columns = api.column_names(statement);
          while ((await api.step(statement)) === row)
            rows.push(
              Object.fromEntries(
                columns.map((column, i) => {
                  const value = api.column(statement, i);
                  // The value is a view of memory that the next step reuses.
                  return [column, value instanceof Uint8Array ? value.slice() : value];
                }),
              ),
            );
        }
      } catch (error) {
        throw await cause(error);
      }
      return rows as never[];
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}

/**
 * One table in a SQLite file, queried with SQL in the app. sdb build generates this from sqlite()
 * in the config. Each table has its own file, so a query reads one table.
 */
export function sqlite<S extends LogicalSchema, const C extends Record<string, Stored>>(
  table: Table<S>,
  searches: C,
) {
  const logical = table[schemaKey];
  const [[id, stored], ...rest] = Object.entries(searches);
  if (rest.length) throw Error("Declare one sqlite() search for a table");
  return {
    engine,
    logical,
    contract: { [id]: stored },
    write: (context: SeparateOutput) => writeDatabase(context, logical, stored),
    bind: (context: SeparateFiles) => ({ [id]: open(stored.table, context) }) as { [K in keyof C]: Sql },
  };
}
