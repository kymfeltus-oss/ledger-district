import "server-only";
import { createHash } from "node:crypto";

type RedisArgument = string | number;
type StoreConfiguration = { url: string; token: string; prefix: string };

function configuration(): StoreConfiguration | null {
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const namespace = process.env.LD_INTEGRATION_NAMESPACE;
  if (!token || !namespace || !/^[a-z0-9][a-z0-9-]{2,30}$/.test(namespace)) return null;
  try {
    const url = new URL(process.env.UPSTASH_REDIS_REST_URL ?? "");
    const local = !process.env.VERCEL && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) return null;
    return { url: url.href.replace(/\/$/, ""), token, prefix: "{ledger-district-" + namespace + "}:" };
  } catch {
    return null;
  }
}

export function integrationStoreConfigured() {
  return Boolean(configuration());
}

async function command<T>(store: StoreConfiguration, args: RedisArgument[]): Promise<T> {
  const response = await fetch(store.url, {
    method: "POST", headers: { Authorization: "Bearer " + store.token, "Content-Type": "application/json" },
    body: JSON.stringify(args), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw new Error("Integration state unavailable");
  const reply = await response.json() as { result?: T; error?: unknown };
  if (reply.error || reply.result === undefined) throw new Error("Integration state unavailable");
  return reply.result;
}

const limitScript = [
  "for i,key in ipairs(KEYS) do",
  "  local value = tonumber(redis.call('GET', key) or '0')",
  "  if value >= tonumber(ARGV[i]) then return math.max(1, redis.call('TTL', key)) end",
  "end",
  "for _,key in ipairs(KEYS) do",
  "  if redis.call('INCR', key) == 1 then redis.call('EXPIRE', key, ARGV[#KEYS+1]) end",
  "end",
  "return 0",
].join("\n");

export async function checkInquiryBudget(client: string, sender: string) {
  const store = configuration();
  if (!store) throw new Error("Integration state unavailable");
  const result = await command<number>(store, ["EVAL", limitScript, 3,
    store.prefix + "inquiry:ip:" + client, store.prefix + "inquiry:sender:" + sender,
    store.prefix + "inquiry:global", 5, 3, 60, 900]);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error("Integration state unavailable");
  return result;
}

const eventScript = [
  "if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end",
  "local previous = redis.call('HGET', KEYS[2], 'rank')",
  "if not previous or tonumber(ARGV[1]) > tonumber(previous) then",
  "  redis.call('HSET', KEYS[2], 'rank', ARGV[1], 'state', ARGV[2])",
  "  redis.call('EXPIRE', KEYS[2], ARGV[3])",
  "  redis.call('SET', KEYS[1], '1', 'EX', ARGV[3])",
  "  return 1",
  "end",
  "redis.call('SET', KEYS[1], '1', 'EX', ARGV[3])",
  "return 0",
].join("\n");

const retention = 90 * 86400;
const keyPart = (id: string) => createHash("sha256").update(id).digest("hex");

export async function recordIntegrationState(provider: "stripe" | "calendly", event: string, subject: string, rank: number, state: string) {
  const store = configuration();
  if (!store) throw new Error("Integration state unavailable");
  const prefix = store.prefix + provider + ":";
  const result = await command<number>(store, ["EVAL", eventScript, 2,
    prefix + "event:" + keyPart(event), prefix + "state:" + keyPart(subject), rank, state, retention]);
  if (result !== 0 && result !== 1) throw new Error("Integration state unavailable");
  return result === 1;
}

export async function integrationState(provider: "stripe" | "calendly", subject: string) {
  const store = configuration();
  return store ? command<string | null>(store, ["HGET", store.prefix + provider + ":state:" + keyPart(subject), "state"]) : null;
}
