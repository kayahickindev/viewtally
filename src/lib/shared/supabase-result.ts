// One copy of the Supabase result check.

type Reply = { data: unknown; error: { message: string } | null };

/**
 * A reply's data once its error is ruled out: the success branch of a
 * supabase-js union, or `data` as declared for a plain reply type.
 */
type ReplyData<R extends Reply> = [Extract<R, { error: null }>] extends [never]
  ? R["data"]
  : Extract<R, { error: null }>["data"];

/**
 * The rows of a Supabase reply, or an Error that reads "<what>: <message>".
 * Typed from the reply's success branch: `.single()` gives the row and
 * `.maybeSingle()` the row or null, never the error branch's null.
 */
export function must<R extends Reply>(res: R, what: string): ReplyData<R> {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data as ReplyData<R>;
}
