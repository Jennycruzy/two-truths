// A fetch that cannot be pointed at a private address by a DNS trick. The usual check (resolve the host, look at the answer, then fetch)
// resolves twice: a host can answer with a public address the first time and 127.0.0.1 the second. Here the address that is checked is
// the address that is connected to: the lookup used to open each connection refuses a private answer itself.
import { lookup } from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";
import { isPrivateAddress } from "./fetcher.ts";

type Answer = { address: string; family: number };
type Callback = (err: Error | null, address?: string | Answer[], family?: number) => void;

/** The lookup the connection uses: every address the name resolves to must be public, and only those are connected to. */
export function safeLookup(
  hostname: string,
  options: { all?: boolean } | number | undefined,
  cb: Callback,
  resolveAll: (host: string) => Promise<Answer[]> = (h) => new Promise((ok, no) => lookup(h, { all: true }, (e, a) => (e ? no(e) : ok(a as Answer[])))),
): void {
  resolveAll(hostname).then(
    (answers) => {
      if (answers.length === 0) return cb(new Error("host does not resolve"));
      if (answers.some((a) => isPrivateAddress(a.address))) return cb(new Error("host resolves to a private address"));
      if (typeof options === "object" && options?.all) return cb(null, answers);
      cb(null, answers[0].address, answers[0].family);
    },
    (e) => cb(e instanceof Error ? e : new Error("host does not resolve")),
  );
}

const agent = new Agent({ connect: { lookup: (h: string, o: never, cb: Callback) => safeLookup(h, o, cb) } as never });

/** Same call as fetch; every connection it opens goes through safeLookup. */
export const pinnedFetch = ((input: unknown, init?: Record<string, unknown>) => undiciFetch(input as never, { ...init, dispatcher: agent } as never)) as unknown as typeof fetch;
(pinnedFetch as unknown as { checksDns: boolean }).checksDns = true;
