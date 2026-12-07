// app/api/subdomains/route.ts — поддомены из журналов сертификатов (Certificate Transparency, crt.sh)
import { NextRequest, NextResponse } from "next/server";
import { normalizeDomain } from "../../lib/domain";
import { fetchCrt, parseCerts } from "../../lib/crt";

export async function POST(request: NextRequest) {
  const { domain: raw } = (await request.json().catch(() => ({}))) as { domain?: string };
  const domain = normalizeDomain(raw ?? "");
  if (!domain) return NextResponse.json({ error: "invalid_domain", detail: "Введите домен, например example.com" }, { status: 400 });

  try {
    const { names } = parseCerts(await fetchCrt(domain), domain);
    const all = names.map((n) => n.name);
    return NextResponse.json({
      domain,
      count: all.length,
      subdomains: all.slice(0, 300),
      details: names.slice(0, 300).map(({ name, firstSeen, lastSeen, expired }) => ({ name, firstSeen, lastSeen, expired })),
      truncated: all.length > 300,
    });
  } catch (e) {
    console.error("crt.sh failed:", e);
    return NextResponse.json(
      { error: "crt_failed", detail: "Журнал сертификатов не ответил вовремя. У крупных доменов так бывает: попробуйте позже или другой домен." },
      { status: 504 },
    );
  }
}