// Определение технологий сайта по заголовкам и HTML, идентификаторы счётчиков и оценка защиты.
export type Tech = { name: string; category: string };
export type SiteIds = { kind: string; value: string }[];

const RULES: { name: string; category: string; header?: [string, RegExp]; html?: RegExp }[] = [
  { name: "WordPress", category: "CMS", html: /wp-content\/|wp-includes\/|<meta[^>]+generator[^>]+WordPress/i },
  { name: "Joomla", category: "CMS", html: /<meta[^>]+generator[^>]+Joomla/i },
  { name: "Drupal", category: "CMS", html: /<meta[^>]+generator[^>]+Drupal/i, header: ["x-generator", /drupal/i] },
  { name: "Tilda", category: "Конструктор", html: /tilda(cdn|\.ws)|t-records/i },
  { name: "Wix", category: "Конструктор", html: /static\.wixstatic\.com|wix\.com\/website/i },
  { name: "Shopify", category: "Магазин", html: /cdn\.shopify\.com/i },
  { name: "Next.js", category: "Фреймворк", html: /\/_next\/static\//i, header: ["x-powered-by", /next\.js/i] },
  { name: "Nuxt", category: "Фреймворк", html: /\/_nuxt\//i },
  { name: "React", category: "Библиотека", html: /data-reactroot|__REACT_DEVTOOLS/i },
  { name: "jQuery", category: "Библиотека", html: /jquery[.-][\d.]*(min\.)?js/i },
  { name: "Bootstrap", category: "Библиотека", html: /bootstrap[.-][\d.]*(min\.)?(css|js)/i },
  { name: "PHP", category: "Язык", header: ["x-powered-by", /php/i] },
  { name: "ASP.NET", category: "Язык", header: ["x-powered-by", /asp\.net/i] },
  { name: "Cloudflare", category: "CDN", header: ["server", /cloudflare/i] },
  { name: "Vercel", category: "Хостинг", header: ["server", /vercel/i] },
  { name: "Netlify", category: "Хостинг", header: ["server", /netlify/i] },
  { name: "nginx", category: "Сервер", header: ["server", /nginx/i] },
  { name: "Apache", category: "Сервер", header: ["server", /apache/i] },
  { name: "Google Analytics", category: "Аналитика", html: /google-analytics\.com|googletagmanager\.com\/gtag/i },
  { name: "Google Tag Manager", category: "Аналитика", html: /googletagmanager\.com\/gtm\.js/i },
  { name: "Яндекс Метрика", category: "Аналитика", html: /mc\.yandex\.ru\/metrika/i },
];

export function detectTech(headers: Headers, html: string): Tech[] {
  const found = new Map<string, Tech>();
  for (const r of RULES) {
    const hv = r.header ? headers.get(r.header[0]) : null;
    if ((hv && r.header![1].test(hv)) || (r.html && r.html.test(html))) found.set(r.name, { name: r.name, category: r.category });
  }
  const gen = html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']{1,80})["']/i);
  if (gen && ![...found.keys()].some((n) => gen[1].toLowerCase().startsWith(n.toLowerCase()))) found.set(gen[1], { name: gen[1], category: "Генератор" });
  return [...found.values()];
}

// Одинаковые идентификаторы на разных сайтах указывают на общего владельца или студию.
export function extractIds(html: string): SiteIds {
  const out = new Map<string, { kind: string; value: string }>();
  const add = (kind: string, value: string) => out.set(kind + value, { kind, value });
  for (const m of html.matchAll(/\b(G-[A-Z0-9]{6,12}|UA-\d{4,10}-\d{1,3}|GTM-[A-Z0-9]{4,8})\b/g)) add("google", m[1]);
  for (const m of html.matchAll(/ym\(\s*(\d{5,10})\s*,/g)) add("yandex-metrika", m[1]);
  for (const m of html.matchAll(/mc\.yandex\.ru\/watch\/(\d{5,10})/g)) add("yandex-metrika", m[1]);
  return [...out.values()].slice(0, 12);
}

const WEIGHTS: Record<string, number> = {
  "strict-transport-security": 25,
  "content-security-policy": 25,
  "x-content-type-options": 15,
  "x-frame-options": 15,
  "referrer-policy": 10,
  "permissions-policy": 10,
};

export function gradeSecurity(security: Record<string, boolean>) {
  let score = 0;
  for (const [k, w] of Object.entries(WEIGHTS)) if (security[k]) score += w;
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 55 ? "C" : score >= 30 ? "D" : "F";
  return { score, grade };
}