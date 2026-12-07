// Сверка ссылок с базами фишинга и вредоносных адресов: URLhaus (abuse.ch) и PhishTank.
// Главное правило: «не удалось проверить» никогда не превращается в «чисто».
import type { Expansion } from "./unshorten";

export type FeedStatus = "listed" | "suspicious" | "clean" | "unavailable" | "not_configured";
export type FeedSource = "urlhaus" | "phishtank";
export type FeedResult = {
  status: FeedStatus;
  detail?: string; // пояснение: что нашли или почему не удалось проверить
  link?: string; // страница записи в базе
  notes?: string[]; // дополнительные сведения, на вердикт не влияют
};
export type UrlCheck = { url: string; urlhaus: FeedResult; phishtank: FeedResult };
export type Verdict = "danger" | "warning" | "clean" | "unknown";
export type LinkCheckResult = {
  input: string;
  shortener: boolean;
  expansion: Expansion;
  checks: UrlCheck[];
  verdict: Verdict;
};

export const MAX_CHECKED = 5; // сколько адресов из цепочки сверяем (лимиты у баз небольшие)

const FEED_TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const PT_USER_AGENT = "phishtank/uroboros-osint";

class FeedError extends Error {}

// ── Небольшой кэш в памяти: одинаковые проверки не расходуют лимиты баз ──
const cache = new Map<string, { at: number; value: FeedResult }>();
async function cached(key: string, fn: () => Promise<FeedResult>): Promise<FeedResult> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await fn();
  // Сбои не кэшируем, иначе временная ошибка «залипнет» на 10 минут
  if (value.status !== "unavailable") {
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}

function failure(e: unknown): FeedResult {
  return { status: "unavailable", detail: e instanceof FeedError ? e.message : "Сервис не ответил вовремя" };
}

// Ссылки из ответов внешних сервисов показываем только если они ведут на ожидаемый домен
function safeLink(raw: unknown, host: string): string | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && (u.hostname === host || u.hostname === "www." + host) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

type Json = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const truthy = (v: unknown): boolean => v === true || ["y", "yes", "true", "1"].includes(str(v).toLowerCase());

// ── URLhaus ──
const THREAT_RU: Record<string, string> = { malware_download: "распространение вредоносных файлов" };

async function urlhausPost(endpoint: "url" | "host", field: string, value: string, key: string): Promise<Json> {
  let res: Response;
  try {
    res = await fetch(`https://urlhaus-api.abuse.ch/v1/${endpoint}/`, {
      method: "POST",
      headers: { "Auth-Key": key, "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Uroboros-OSINT/1.0" },
      body: new URLSearchParams({ [field]: value }),
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new FeedError("URLhaus не ответил вовремя");
  }
  if (res.status === 401 || res.status === 403) throw new FeedError("URLhaus не принял ключ URLHAUS_AUTH_KEY");
  if (res.status === 429) throw new FeedError("Превышен лимит запросов URLhaus");
  if (!res.ok) throw new FeedError(`URLhaus ответил с ошибкой ${res.status}`);
  try {
    return (await res.json()) as Json;
  } catch {
    throw new FeedError("URLhaus вернул непонятный ответ");
  }
}

// Хост сам по себе — не приговор: на общих хостингах рядом с вредоносными файлами лежат обычные сайты.
// Поэтому сведения о хосте идут в заметки и на вердикт не влияют.
async function urlhausHostNotes(host: string, key: string): Promise<string[]> {
  const j = await urlhausPost("host", "host", host, key);
  if (j.query_status !== "ok") return [];
  const notes: string[] = [];
  const urls = Array.isArray(j.urls) ? (j.urls as Json[]) : [];
  const total = Number(j.url_count) || urls.length;
  const online = urls.filter((u) => u.url_status === "online").length;
  notes.push(`Хост ${host} встречается в URLhaus: ${total} адресов, онлайн сейчас — ${online}. На общих хостингах это не значит, что вредоносен весь сайт.`);
  const bl = (j.blacklists ?? {}) as Json;
  for (const [name, label] of [["spamhaus_dbl", "Spamhaus DBL"], ["surbl", "SURBL"]] as const) {
    const v = str(bl[name]);
    if (v && v !== "not listed") notes.push(`${label}: ${v}`);
  }
  return notes;
}

export async function checkUrlhaus(url: string): Promise<FeedResult> {
  const key = process.env.URLHAUS_AUTH_KEY;
  if (!key) return { status: "not_configured", detail: "Не задан URLHAUS_AUTH_KEY (бесплатный ключ: auth.abuse.ch)" };
  return cached("urlhaus:" + url, async () => {
    try {
      let host = "";
      try {
        host = new URL(url).hostname;
      } catch {}
      const [j, notes] = await Promise.all([
        urlhausPost("url", "url", url, key),
        host ? urlhausHostNotes(host, key).catch(() => [] as string[]) : Promise.resolve([] as string[]),
      ]);
      if (j.query_status === "ok") {
        const parts = [THREAT_RU[str(j.threat)] ?? (str(j.threat) || "вредоносный адрес")];
        if (j.url_status === "online") parts.push("сейчас онлайн");
        else if (j.url_status === "offline") parts.push("сейчас офлайн");
        const tags = Array.isArray(j.tags) ? (j.tags as unknown[]).map(str).filter(Boolean) : [];
        if (tags.length) parts.push("теги: " + tags.slice(0, 6).join(", "));
        return { status: "listed", detail: parts.join(", "), link: safeLink(j.urlhaus_reference, "urlhaus.abuse.ch"), notes };
      }
      if (j.query_status === "no_results") return { status: "clean", notes };
      return { status: "unavailable", detail: `URLhaus: ${str(j.query_status) || "неожиданный ответ"}` };
    } catch (e) {
      return failure(e);
    }
  });
}

// ── PhishTank ──
export async function checkPhishtank(url: string): Promise<FeedResult> {
  return cached("phishtank:" + url, async () => {
    try {
      const body = new URLSearchParams({ url: Buffer.from(url).toString("base64"), format: "json" });
      const appKey = process.env.PHISHTANK_APP_KEY; // необязателен, но с ним лимит выше
      if (appKey) body.set("app_key", appKey);

      let res: Response;
      try {
        res = await fetch("https://checkurl.phishtank.com/checkurl/", {
          method: "POST",
          headers: { "User-Agent": PT_USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
          body,
          signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
          cache: "no-store",
        });
      } catch {
        throw new FeedError("PhishTank не ответил вовремя");
      }
      if (res.status === 509 || res.status === 429) {
        throw new FeedError("Превышен лимит запросов PhishTank" + (appKey ? "" : " (с PHISHTANK_APP_KEY он выше)"));
      }
      if (!res.ok) throw new FeedError(`PhishTank ответил с ошибкой ${res.status}`);
      let j: Json;
      try {
        j = (await res.json()) as Json;
      } catch {
        throw new FeedError("PhishTank вернул непонятный ответ");
      }

      const r = (j.results ?? null) as Json | null;
      if (!r) throw new FeedError("PhishTank вернул неожиданный ответ");
      if (!truthy(r.in_database)) return { status: "clean" };

      const link = safeLink(r.phish_detail_page, "phishtank.com");
      if (truthy(r.valid)) {
        return { status: "listed", detail: "подтверждённый фишинг" + (r.verified_at ? `, проверено ${str(r.verified_at).slice(0, 10)}` : ""), link };
      }
      if (!truthy(r.verified)) return { status: "suspicious", detail: "есть жалоба на фишинг, проверка сообществом ещё не завершена", link };
      return { status: "clean", notes: ["Адрес был в PhishTank, но проверка не подтвердила фишинг."], link };
    } catch (e) {
      return failure(e);
    }
  });
}

// ── Сборка результата ──
export async function checkUrls(urls: string[]): Promise<UrlCheck[]> {
  return Promise.all(
    urls.slice(0, MAX_CHECKED).map(async (url) => {
      const [urlhaus, phishtank] = await Promise.all([checkUrlhaus(url), checkPhishtank(url)]);
      return { url, urlhaus, phishtank };
    }),
  );
}

export function verdictOf(checks: UrlCheck[]): Verdict {
  const all = checks.flatMap((c) => [c.urlhaus.status, c.phishtank.status]);
  if (all.includes("listed")) return "danger";
  if (all.includes("suspicious")) return "warning";
  if (all.every((s) => s === "unavailable" || s === "not_configured")) return "unknown";
  return "clean";
}