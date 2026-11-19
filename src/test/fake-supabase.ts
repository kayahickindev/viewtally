// In-memory stand-in for the supabase-js client used by server-route and
// edge-function tests. Every query is recorded as an `Op`; a per-test resolver
// decides what each query returns. Unresolved reads return no rows.

export type Filter = { kind: string; column: string; value: unknown };

export type Op = {
  table: string;
  action: "select" | "insert" | "update" | "upsert" | "delete";
  columns?: string;
  payload?: unknown;
  options?: unknown;
  filters: Filter[];
  single: "single" | "maybeSingle" | null;
  authorization: string | null;
};

export type Result = { data: unknown; error: unknown };
export type Resolver = (op: Op) => Partial<Result> | undefined;
export type RpcResolver = (name: string, args: Record<string, unknown>) => Partial<Result>;

export type FakeState = {
  ops: Op[];
  rpcs: Array<{ name: string; args: Record<string, unknown> }>;
  uploads: Array<{ bucket: string; path: string }>;
  resolve: Resolver;
  rpc: RpcResolver;
  // Token -> user id accepted by auth.getUser
  users: Record<string, string>;
};

export function createFakeState(): FakeState {
  return {
    ops: [],
    rpcs: [],
    uploads: [],
    resolve: () => undefined,
    rpc: () => ({ data: { allowed: true }, error: null }),
    users: {},
  };
}

export function resetFakeState(state: FakeState) {
  state.ops.length = 0;
  state.rpcs.length = 0;
  state.uploads.length = 0;
  state.resolve = () => undefined;
  state.rpc = () => ({ data: { allowed: true }, error: null });
  state.users = {};
}

export function eqValue(op: Op, column: string): unknown {
  return op.filters.find((f) => f.kind === "eq" && f.column === column)?.value;
}

export function writes(state: FakeState, table?: string) {
  return state.ops.filter((op) => op.action !== "select" && (!table || op.table === table));
}

function finish(op: Op, state: FakeState): Result {
  state.ops.push(op);
  const resolved = state.resolve(op) ?? {};
  const fallback = op.single ? null : op.action === "select" ? [] : null;
  return {
    data: "data" in resolved ? resolved.data : fallback,
    error: resolved.error ?? null,
  };
}

function builder(state: FakeState, table: string, authorization: string | null) {
  const op: Op = { table, action: "select", filters: [], single: null, authorization };
  const filter = (kind: string) => (column: string, value?: unknown, extra?: unknown) => {
    op.filters.push({ kind, column, value: extra === undefined ? value : [value, extra] });
    return chain;
  };
  const chain: Record<string, unknown> = {
    select(columns?: string) {
      if (op.action === "select") op.columns = columns;
      return chain;
    },
    insert(payload: unknown, options?: unknown) {
      op.action = "insert";
      op.payload = payload;
      op.options = options;
      return chain;
    },
    update(payload: unknown) {
      op.action = "update";
      op.payload = payload;
      return chain;
    },
    upsert(payload: unknown, options?: unknown) {
      op.action = "upsert";
      op.payload = payload;
      op.options = options;
      return chain;
    },
    delete() {
      op.action = "delete";
      return chain;
    },
    eq: filter("eq"),
    neq: filter("neq"),
    in: filter("in"),
    is: filter("is"),
    not: filter("not"),
    gt: filter("gt"),
    gte: filter("gte"),
    lt: filter("lt"),
    lte: filter("lte"),
    ilike: filter("ilike"),
    or: (value: string) => {
      op.filters.push({ kind: "or", column: "", value });
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    maybeSingle() {
      op.single = "maybeSingle";
      return Promise.resolve(finish(op, state));
    },
    single() {
      op.single = "single";
      return Promise.resolve(finish(op, state));
    },
    then(onFulfilled: (value: Result) => unknown, onRejected?: (reason: unknown) => unknown) {
      return Promise.resolve(finish(op, state)).then(onFulfilled, onRejected);
    },
  };
  return chain;
}

export function createFakeClient(state: FakeState, options?: unknown) {
  const headers = (options as { global?: { headers?: Record<string, string> } } | undefined)?.global
    ?.headers;
  const authorization = headers?.Authorization ?? headers?.authorization ?? null;
  const tokenFrom = (value: string | null | undefined) =>
    value?.replace(/^Bearer\s+/i, "").trim() || null;
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    state.rpcs.push({ name, args });
    const result = state.rpc(name, args);
    return { data: result.data ?? null, error: result.error ?? null };
  };
  return {
    from: (table: string) => builder(state, table, authorization),
    // Tables in another schema are recorded as "schema.table".
    schema: (name: string) => ({
      from: (table: string) => builder(state, `${name}.${table}`, authorization),
      rpc,
    }),
    rpc,
    auth: {
      getUser: async (jwt?: string) => {
        const token = tokenFrom(jwt) ?? tokenFrom(authorization);
        const id = token ? state.users[token] : undefined;
        if (!id) return { data: { user: null }, error: { message: "invalid token" } };
        return { data: { user: { id } }, error: null };
      },
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string) => {
          state.uploads.push({ bucket, path });
          return { data: { path }, error: null };
        },
        createSignedUrl: async (path: string) => ({
          data: { signedUrl: `https://storage.test/${bucket}/${path}` },
          error: null,
        }),
      }),
    },
  };
}
