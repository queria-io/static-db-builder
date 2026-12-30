// Logical access requirements. A plugin neither picks files nor addresses partitions.
export type Access =
  | { by: "all"; order: readonly string[] }
  | {
      order: readonly string[];
      by: "key" | "prefix";
      key: string;
      rows?: number;
      stable?: boolean;
      distinct?: boolean;
      logical?: import("../../../core/logical.js").LogicalSchema;
      keysPerQuery?: number;
      /** Each key has one row, made of lists. This one has the most items, so it tells the size. */
      list?: string;
      /** Numbered batches keyed by "batch:term". The dictionary gives each term’s row count. */
      postings?: { dictionary: string; rows: number | "auto" };
      /** Share files so that the rows in each cost about as much as its fixed part. */
      balanced?: true;
      filterBy?: string;
      /** Accept blank text as a filter value. Rejected by default. */
      blankValues?: true;
      unfiltered?: { table: string; column: string; max: number };
    };
export type Index = { tables(name: string): Record<string, Access> };
export type Match<Q, R> = {
  key: (q: Q) => string;
  accept: (q: Q, row: R) => boolean;
  order: readonly string[];
};
