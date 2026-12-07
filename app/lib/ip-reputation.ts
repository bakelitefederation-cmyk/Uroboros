// Репутация IP: сверка с публичными списками (DNSBL, Tor, StopForumSpam) и, если заданы ключи,
// с VirusTotal и AbuseIPDB. Главное правило то же, что и в blocklists.ts:
// «не удалось проверить» никогда не превращается в «чисто».
import dns from "dns/promises";
import net from "net";

export type RepStatus = "listed" | "suspicious" | "clean" | "unavailable" | "not_configured" | "not_applicable";
export type RepCategory = "spam" | "abuse" | "anonymizer";
export type RepSource = {
  id: string;
  name: string;
  category: RepCategory;
  status: RepStatus;
  detail?: string;
  link?: string;
};
export type RepVerdict = "danger" | "warning" | "clean" | "unknown";
export type IpReputation = {
  ip: string;
  version: 4 | 6;
  verdict: RepVerdict;
  sources: RepSource[];
  notes: string[]; // сведения о сети: на вердикт не влияют
};

const TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const UA = "Uroboros-OSINT/1.0";

// ── Кэш в памяти. Сбои не кэшируем: временная ошибка не должна «залипнуть» ──
const cache = new Map<string, { at: number; value: RepSource }>();
async function cached(key: string, fn: () => Promise<RepSource>): Promise<RepSource> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await fn();
  if (value.status !== "unavailable") {
    if (cache.size > 800) cache.clear();
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}

function withTimeout<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

// ── DNSBL ──
type Dnsbl = { id: string; name: string; zone: string; category: RepCategory; link: string; codes?: Record<string, string> };
const DNSBLS: Dnsbl[] = [
  {
    id: "spamhaus",
    name: "Spamhaus ZEN",
    zone: "zen.spamhaus.org",
    category: "spam",
    link: "https://check.spamhaus.org/results/?query=",
    codes: {
      "127.0.0.2": "SBL: источник спама",
      "127.0.0.3": "SBL CSS: источник спама",
      "127.0.0.4": "XBL: заражённая машина или эксплойты",
      "127.0.0.9": "SBL DROP: перехваченная сеть",
      "127.0.0.10": "PBL: адрес не должен отправлять почту напрямую",
      "127.0.0.11": "PBL: адрес не должен отправлять почту напрямую",
    },
  },
  { id: "spamcop", name: "SpamCop", zone: "bl.spamcop.net", category: "spam", link: "https://www.spamcop.net/bl.shtml?" },
  { id: "dronebl", name: "DroneBL", zone: "dnsbl.dronebl.org", category: "abuse", link: "https://dronebl.org/lookup?ip=" },
  { id: "uceprotect", name: "UCEPROTECT L1", zone: "dnsbl-1.uceprotect.net", category: "spam", link: "https://www.uceprotect.net/en/rblcheck.php?ipr=" },
  { id: "psbl", name: "PSBL", zone: "psbl.surriel.com", category: "spam", link: "https://psbl.org/listing?ip=" },
  { id: "s5h", name: "S5H", zone: "all.s5h.net", category: "spam", link: "http://www.usenix.org.uk/content/rbl.html" },
];

function reverseV4(ip: string): string {
  return ip.split(".").reverse().join(".");
}

// «Адрес не найден» (NXDOMAIN) выглядит так же, как сбой DNS или недоступный список.
// Поэтому «чисто» засчитываем, только если сама зона списка отвечает.
const zoneCache = new Map<string, { at: number; alive: boolean }>();
async function zoneAlive(zone: string): Promise<boolean> {
  const hit = zoneCache.get(zone);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.alive;
  let alive = false;
  try {
    alive = (await withTimeout(dns.resolveSoa(zone))) != null;
  } catch {
    try {
      alive = (await withTimeout(dns.resolveNs(zone))).length > 0;
    } catch {
      alive = false;
    }
  }
  if (alive) zoneCache.set(zone, { at: Date.now(), alive }); // сбой не запоминаем
  return alive;
}

async function checkDnsbl(ip: string, l: Dnsbl): Promise<RepSource> {
  const base = { id: l.id, name: l.name, category: l.category };
  return cached(`dnsbl:${l.id}:${ip}`, async () => {
    try {
      const addrs = await withTimeout(dns.resolve4(`${reverseV4(ip)}.${l.zone}`));
      // 127.255.255.x: список отказал в обслуживании (открытый резолвер, лимит), это не «найден»
      if (addrs.some((a) => a.startsWith("127.255.255."))) {
        return { ...base, status: "unavailable", detail: "Список не принял запрос с этого DNS-резолвера (лимит или открытый резолвер)" };
      }
      const hits = addrs.filter((a) => a.startsWith("127."));
      if (!hits.length) return { ...base, status: "unavailable", detail: "Неожиданный ответ списка" };
      const why = hits.map((a) => l.codes?.[a]).filter(Boolean);
      return { ...base, status: "listed", detail: why.length ? [...new Set(why)].join("; ") : "адрес есть в списке", link: l.link + ip };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOTFOUND" || code === "ENODATA") {
        if (await zoneAlive(l.zone)) return { ...base, status: "clean" };
        return { ...base, status: "unavailable", detail: "Не удалось связаться со списком: DNS-запрос не прошёл" };
      }
      return { ...base, status: "unavailable", detail: "Список не ответил вовремя" };
    }
  });
}

// ── Tor ──
let torCache: { at: number; set: Set<string> } | null = null;
async function torExitSet(): Promise<Set<string>> {
  if (torCache && Date.now() - torCache.at < 60 * 60 * 1000) return torCache.set;
  const res = await fetch("https://check.torproject.org/torbulkexitlist", {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error("tor " + res.status);
  const text = await res.text();
  const set = new Set(text.split(/\s+/).filter((l) => net.isIP(l)));
  if (set.size < 100) throw new Error("tor list too small"); // обрезанный ответ не считаем списком
  torCache = { at: Date.now(), set };
  return set;
}

async function checkTor(ip: string): Promise<RepSource> {
  const base = { id: "tor", name: "Tor (список выходных узлов)", category: "anonymizer" as const };
  try {
    const set = await torExitSet();
    return set.has(ip)
      ? { ...base, status: "listed", detail: "выходной узел Tor: трафик идёт через анонимную сеть", link: "https://metrics.torproject.org/rs.html#search/" + ip }
      : { ...base, status: "clean" };
  } catch {
    return { ...base, status: "unavailable", detail: "Список выходных узлов Tor не загрузился" };
  }
}

// ── StopForumSpam (без ключа) ──
async function checkStopForumSpam(ip: string): Promise<RepSource> {
  const base = { id: "sfs", name: "StopForumSpam", category: "spam" as const };
  return cached("sfs:" + ip, async () => {
    try {
      const res = await fetch(`https://api.stopforumspam.org/api?json&ip=${encodeURIComponent(ip)}`, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
      if (res.status === 429) return { ...base, status: "unavailable", detail: "Превышен лимит запросов" };
      if (!res.ok) return { ...base, status: "unavailable", detail: `Сервис ответил с ошибкой ${res.status}` };
      const j = (await res.json()) as { success?: number; ip?: { appears?: number; frequency?: number; lastseen?: string; confidence?: number } };
      if (j.success !== 1 || !j.ip) return { ...base, status: "unavailable", detail: "Неожиданный ответ сервиса" };
      if (!j.ip.appears) return { ...base, status: "clean" };
      const parts = [`жалоб на спам в форумах и регистрациях: ${j.ip.frequency ?? "?"}`];
      if (j.ip.lastseen) parts.push(`последняя ${j.ip.lastseen.slice(0, 10)}`);
      if (typeof j.ip.confidence === "number") parts.push(`уверенность ${Math.round(j.ip.confidence)}%`);
      const strong = (j.ip.confidence ?? 0) >= 50 || (j.ip.frequency ?? 0) >= 5;
      return { ...base, status: strong ? "listed" : "suspicious", detail: parts.join(", "), link: "https://www.stopforumspam.com/ipcheck/" + ip };
    } catch {
      return { ...base, status: "unavailable", detail: "Сервис не ответил вовремя" };
    }
  });
}

// ── VirusTotal (ключ уже используется модулем проверки ссылок) ──
async function checkVirusTotal(ip: string): Promise<RepSource> {
  const base = { id: "virustotal", name: "VirusTotal", category: "abuse" as const };
  const key = process.env.VIRUSTOTAL_API_KEY;
  if (!key) return { ...base, status: "not_configured", detail: "Не задан VIRUSTOTAL_API_KEY" };
  return cached("vt:" + ip, async () => {
    try {
      const res = await fetch(`https://www.virustotal.com/api/v3/ip_addresses/${encodeURIComponent(ip)}`, {
        headers: { "x-apikey": key, "User-Agent": UA },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
      if (res.status === 429) return { ...base, status: "unavailable", detail: "Превышен лимит запросов VirusTotal" };
      if (res.status === 401 || res.status === 403) return { ...base, status: "unavailable", detail: "VirusTotal не принял ключ" };
      if (res.status === 404) return { ...base, status: "clean", detail: "VirusTotal не знает этот адрес" };
      if (!res.ok) return { ...base, status: "unavailable", detail: `VirusTotal ответил с ошибкой ${res.status}` };
      const j = (await res.json()) as { data?: { attributes?: { last_analysis_stats?: Record<string, number> } } };
      const st = j.data?.attributes?.last_analysis_stats;
      if (!st) return { ...base, status: "unavailable", detail: "Неожиданный ответ VirusTotal" };
      const mal = st.malicious ?? 0;
      const sus = st.suspicious ?? 0;
      const total = Object.values(st).reduce((a, b) => a + b, 0);
      const link = "https://www.virustotal.com/gui/ip-address/" + ip;
      const detail = `вредоносным считают ${mal}, подозрительным ${sus} из ${total} движков`;
      if (mal >= 3) return { ...base, status: "listed", detail, link };
      if (mal >= 1 || sus >= 1) return { ...base, status: "suspicious", detail, link };
      return { ...base, status: "clean", detail, link };
    } catch {
      return { ...base, status: "unavailable", detail: "VirusTotal не ответил вовремя" };
    }
  });
}

// ── AbuseIPDB (необязательно) ──
async function checkAbuseIpdb(ip: string): Promise<RepSource> {
  const base = { id: "abuseipdb", name: "AbuseIPDB", category: "abuse" as const };
  const key = process.env.ABUSEIPDB_API_KEY;
  if (!key) return { ...base, status: "not_configured", detail: "Не задан ABUSEIPDB_API_KEY (бесплатный ключ: abuseipdb.com)" };
  return cached("abuseipdb:" + ip, async () => {
    try {
      const res = await fetch(`https://api.abuseipdb.com/api/v2/check?ipAddress=${encodeURIComponent(ip)}&maxAgeInDays=90`, {
        headers: { Key: key, Accept: "application/json", "User-Agent": UA },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
      if (res.status === 429) return { ...base, status: "unavailable", detail: "Превышен лимит запросов AbuseIPDB" };
      if (res.status === 401 || res.status === 403) return { ...base, status: "unavailable", detail: "AbuseIPDB не принял ключ" };
      if (!res.ok) return { ...base, status: "unavailable", detail: `AbuseIPDB ответил с ошибкой ${res.status}` };
      const j = (await res.json()) as { data?: { abuseConfidenceScore?: number; totalReports?: number; lastReportedAt?: string | null } };
      const d = j.data;
      if (!d || typeof d.abuseConfidenceScore !== "number") return { ...base, status: "unavailable", detail: "Неожиданный ответ AbuseIPDB" };
      const score = d.abuseConfidenceScore;
      const parts = [`индекс злоупотреблений ${score}%`, `жалоб за 90 дней: ${d.totalReports ?? 0}`];
      if (d.lastReportedAt) parts.push(`последняя ${d.lastReportedAt.slice(0, 10)}`);
      const link = "https://www.abuseipdb.com/check/" + ip;
      const status: RepStatus = score >= 75 ? "listed" : score >= 25 ? "suspicious" : "clean";
      return { ...base, status, detail: parts.join(", "), link };
    } catch {
      return { ...base, status: "unavailable", detail: "AbuseIPDB не ответил вовремя" };
    }
  });
}

// ── Сведения о сети (ip-api, как и в модуле «IP-анализ»): только заметки ──
async function networkNotes(ip: string): Promise<string[]> {
  try {
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,isp,org,as,proxy,hosting,mobile`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const j = (await res.json()) as Record<string, unknown>;
    if (j.status !== "success") return [];
    const notes: string[] = [];
    const owner = [j.isp, j.as].filter((v) => typeof v === "string" && v).join(" / ");
    if (owner) notes.push(`Владелец сети: ${owner}.`);
    if (j.hosting === true) notes.push("Адрес из дата-центра или хостинга: так выглядят серверы, VPN и боты, но и обычные сайты.");
    if (j.proxy === true) notes.push("Адрес похож на VPN или прокси: местоположение пользователя может отличаться.");
    if (j.mobile === true) notes.push("Мобильная сеть: один адрес часто делят тысячи абонентов, поэтому жалобы на него мало говорят об отдельном человеке.");
    return notes;
  } catch {
    return [];
  }
}

export function verdictOf(sources: RepSource[]): RepVerdict {
  const rep = sources.filter((s) => s.category !== "anonymizer");
  const listed = rep.filter((s) => s.status === "listed").length;
  const anon = sources.some((s) => s.category === "anonymizer" && s.status === "listed");
  const suspicious = rep.filter((s) => s.status === "suspicious").length;
  if (listed >= 2) return "danger";
  if (listed === 1 || suspicious >= 1 || anon) return "warning";
  const checked = sources.filter((s) => s.status === "clean").length;
  return checked > 0 ? "clean" : "unknown";
}

export async function checkIpReputation(ip: string): Promise<IpReputation> {
  const version = net.isIPv6(ip) ? 6 : 4;
  const dnsblTasks: Promise<RepSource>[] =
    version === 4
      ? DNSBLS.map((l) => checkDnsbl(ip, l))
      : DNSBLS.map((l) => Promise.resolve<RepSource>({ id: l.id, name: l.name, category: l.category, status: "not_applicable", detail: "Проверка по DNS-спискам работает только для IPv4" }));

  const [sources, notes] = await Promise.all([
    Promise.all([...dnsblTasks, checkTor(ip), checkStopForumSpam(ip), checkVirusTotal(ip), checkAbuseIpdb(ip)]),
    networkNotes(ip),
  ]);
  return { ip, version, verdict: verdictOf(sources), sources, notes };
}
