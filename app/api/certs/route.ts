// app/api/certs/route.ts — история выпуска сертификатов домена из журналов Certificate Transparency
import { NextRequest, NextResponse } from "next/server";
import { normalizeDomain } from "../../lib/domain";
import { fetchCrt, parseCerts, INTERNAL_HINT } from "../../lib/crt";

export async function POST(request: NextRequest) {
  const { domain: raw } = (await request.json().catch(() => ({}))) as { domain?: string };
  const domain = normalizeDomain(raw ?? "");
  if (!domain) return NextResponse.json({ error: "invalid_domain", detail: "Введите домен, например example.com" }, { status: 400 });

  try {
    const { certs, names } = parseCerts(await fetchCrt(domain), domain);

    const issuers: Record<string, number> = {};
    const perYear: Record<string, number> = {};
    for (const c of certs) {
      issuers[c.issuer] = (issuers[c.issuer] ?? 0) + 1;
      const y = c.notBefore.slice(0, 4);
      if (y) perYear[y] = (perYear[y] ?? 0) + 1;
    }
    const dates = certs.map((c) => c.notBefore).filter(Boolean).sort();
    const subs = names.filter((n) => n.name !== domain);

    return NextResponse.json({
      domain,
      certCount: certs.length,
      firstIssued: dates[0] ?? null,
      lastIssued: dates[dates.length - 1] ?? null,
      wildcard: certs.some((c) => c.wildcard),
      issuers: Object.entries(issuers).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
      perYear: Object.entries(perYear).sort().map(([year, count]) => ({ year, count })),
      // старые: имена, у которых последний сертификат уже истёк
      oldNames: subs.filter((n) => n.expired).slice(0, 200),
      // служебные по названию (dev, admin, vpn...): подсказка, а не доказательство
      internalNames: subs.filter((n) => INTERNAL_HINT.test(n.name.slice(0, -domain.length))).slice(0, 100),
      names: subs.slice(0, 300),
      namesTotal: subs.length,
      certs: certs.slice(0, 100).map((c) => ({ id: c.id, issuer: c.issuer, notBefore: c.notBefore, notAfter: c.notAfter, names: c.names.slice(0, 6), more: Math.max(0, c.names.length - 6) })),
      truncated: certs.length > 100 || subs.length > 300,
    });
  } catch (e) {
    console.error("certs failed:", e);
    return NextResponse.json(
      { error: "crt_failed", detail: "Журнал сертификатов не ответил вовремя. У крупных доменов так бывает: попробуйте позже или другой домен." },
      { status: 504 },
    );
  }
}