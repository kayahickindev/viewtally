// Shared harness for /api/* server-route tests. Test files mock the Supabase
// clients with `harness.admin` / `harness.createClient` and call route handlers
// directly.
import {
  createFakeClient,
  createFakeState,
  eqValue,
  resetFakeState,
  type Op,
  type Result,
} from "./fake-supabase";

export const USER = "user-1";
export const TOKEN = "token-user-1";
export const OPERATOR = "operator-1";
export const OPERATOR_TOKEN = "token-operator-1";
export const WS = "11111111-1111-4111-8111-111111111111";
export const OTHER_WS = "22222222-2222-4222-8222-222222222222";

export const state = createFakeState();
export const admin = createFakeClient(state);

export const db = {
  members: new Set<string>(),
  tables: {} as Record<string, (op: Op) => Partial<Result> | undefined>,
};

export function createClient(_url: string, _key: string, options?: unknown) {
  return createFakeClient(state, options);
}

export function resetHarness() {
  resetFakeState(state);
  db.members.clear();
  db.tables = {};
  state.users = { [TOKEN]: USER, [OPERATOR_TOKEN]: OPERATOR };
  process.env.SUPABASE_URL = "http://supabase.test";
  process.env.SUPABASE_PUBLISHABLE_KEY = "publishable";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
  process.env.PLATFORM_OPERATOR_USER_IDS = OPERATOR;
  state.resolve = (op) => {
    if (op.table === "workspace_members" && op.action === "select") {
      const key = `${eqValue(op, "workspace_id")}:${eqValue(op, "user_id")}`;
      return { data: db.members.has(key) ? { role: "owner" } : null };
    }
    return db.tables[op.table]?.(op);
  };
  state.rpc = (name) => ({ data: null, error: { message: `unexpected rpc ${name}` } });
}

export function member(workspaceId = WS, userId = USER) {
  db.members.add(`${workspaceId}:${userId}`);
}

type Handler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;

export async function call(
  route: unknown,
  method: string,
  init: {
    path?: string;
    body?: unknown;
    token?: string | null;
    params?: Record<string, string>;
  } = {},
) {
  const handlers = (route as { options: { server: { handlers: Record<string, Handler> } } }).options
    .server.handlers;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const request = new Request(`http://app.test${init.path ?? "/"}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const response = await handlers[method]({ request, params: init.params ?? {} });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return {
    status: response.status,
    // Route payloads are asserted field by field in tests.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json: json as Record<string, any>,
    text,
    headers: response.headers,
  };
}

export function inserted(table: string) {
  return state.ops.filter((op) => op.table === table && op.action === "insert");
}
