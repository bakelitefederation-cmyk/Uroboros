// Раскрутка коротких ссылок: идём по редиректам вручную и на каждом шаге проверяем,
// что адрес публичный (иначе сервер можно заставить ходить во внутреннюю сеть).
import { isPublicHost } from "./ssrf";

export type Hop = {
  url: string;
  status: number | null; // null — сервер не ответил или мы туда не ходили
  via: "start" | "location" | "meta"; // как попали на этот шаг
  blocked?: boolean; // внутренний адрес или неподдерживаемая цель — запрос не отправлялся
};
export type Stopped = "done" | "blocked" | "unreachable" | "too_many" | "loop" | "deadline";
export type Expansion = {
  chain: Hop[];
  finalUrl: string; // последний шаг, на который реально ходили (его и стоит проверять дальше)
  finalStatus: number | null;
  stopped: Stopped;
};

const MAX_HOPS = 10;
const HOP_TIMEOUT_MS = 5000;
const TOTAL_TIMEOUT_MS = 15000;
const UA = "Uroboros-OSINT/1.0";

// Популярные сервисы сокращения ссылок — только для пометки в интерфейсе.
// Раскрутка работает для любого адреса, а не только для этого списка.
const SHORTENERS = new Set([
  "bit.ly", "t.co", "tinyurl.com", "goo.gl", "ow.ly", "is.gd", "v.gd", "buff.ly", "cutt.ly",
  "rebrand.ly", "t.ly", "tiny.cc", "shorturl.at", "lnkd.in", "s.id", "bit.do", "rb.gy",
  "clck.ru", "vk.cc", "goo.su", "u.to", "qr.ae", "ya.cc", "fb.me", "amzn.to", "youtu.be",
  "wa.me", "t.me", "trib.al", "dlvr.it", "adf.ly", "shorte.st", "bl.ink", "short.io",
]);

export function isKnownShortener(host: string): boolean {
  return SHORTENERS.has(host.toLowerCase().replace(/^www\./, ""));
}

// Принимаем только http(s) на стандартных портах и без логина в адресе.
// Ограничение портов не даёт использовать сервер как сканер внутренних сервисов.
export function parseHttpUrl(raw: string): URL | null {
  let s = (raw || "").trim();
  if (!s || s.length > 2048) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "https://" + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== "80" && u.port !== "443") return null;
  if (!u.hostname.includes(".") && !u.hostname.includes(":")) return null; // localhost и т.п.
  return u;
}

// Некоторые сервисы отдают не 301, а HTML-страницу с <meta http-equiv="refresh">
async function metaRefreshTarget(res: Response, base: string): Promise<string | null> {
  if (res.status !== 200 || !/text\/html/i.test(res.headers.get("content-type") ?? "")) {
    res.body?.cancel().catch(() => {});
    return null;
  }
  let html = "";
  try {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    while (html.length < 16_000) {
      const { done, value } = await reader.read();
      if (done) break;
      html += dec.decode(value, { stream: true });
    }
    reader.cancel().catch(() => {});
  } catch {
    return null;
  }
  const tag = html.match(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/i)?.[0];
  if (!tag) return null;
  const m = tag.match(/content\s*=\s*["']?\s*(\d+(?:\.\d+)?)\s*;\s*url\s*=\s*['"]?([^'">\s]+)/i);
  if (!m || Number(m[1]) > 5) return null; // долгая задержка — это уже обычная страница, а не редирект
  try {
    return new URL(m[2].replace(/&amp;/g, "&"), base).toString();
  } catch {
    return null;
  }
}

export async function expandUrl(startUrl: string): Promise<Expansion> {
  const chain: Hop[] = [];
  const seen = new Set<string>();
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  let next = startUrl;
  let via: Hop["via"] = "start";

  const finish = (stopped: Stopped): Expansion => {
    const reached = chain.filter((h) => !h.blocked);
    const last = reached[reached.length - 1] ?? chain[0];
    return { chain, finalUrl: last.url, finalStatus: last.status, stopped };
  };

  for (let i = 0; i <= MAX_HOPS; i++) {
    if (Date.now() > deadline) return finish("deadline");

    const target = parseHttpUrl(next);
    if (!target || !(await isPublicHost(target.hostname))) {
      chain.push({ url: next, status: null, via, blocked: true });
      return finish("blocked");
    }
    const url = target.toString();
    if (seen.has(url)) return finish("loop");
    seen.add(url);

    let res: Response;
    try {
      res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(HOP_TIMEOUT_MS, Math.max(1000, deadline - Date.now()))),
        headers: { "User-Agent": UA, Accept: "text/html,*/*;q=0.8" },
        cache: "no-store",
      });
    } catch {
      chain.push({ url, status: null, via });
      return finish("unreachable");
    }
    chain.push({ url, status: res.status, via });

    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      res.body?.cancel().catch(() => {});
      try {
        next = new URL(loc, url).toString();
      } catch {
        return finish("done");
      }
      via = "location";
      continue;
    }

    const meta = await metaRefreshTarget(res, url);
    if (meta) {
      next = meta;
      via = "meta";
      continue;
    }
    return finish("done");
  }
  return finish("too_many");
}