// Общий разбор журналов сертификатов (Certificate Transparency) через crt.sh
export type CrtRow = {
  id: number;
  issuer_name: string;
  common_name: string;
  name_value: string;
  not_before: string;
  not_after: string;
  serial_number?: string;
};

export type Cert = {
  id: number;
  issuer: string;
  notBefore: string; // YYYY-MM-DD
  notAfter: string;
  names: string[];
  wildcard: boolean;
};

export type NameInfo = { name: string; firstSeen: string; lastSeen: string; expired: boolean; certs: number };

export async function fetchCrt(domain: string): Promise<CrtRow[]> {
  const res = await fetch(`https://crt.sh/?q=${encodeURIComponent("%." + domain)}&output=json`, {
    signal: AbortSignal.timeout(12000),
    headers: { "User-Agent": "Uroboros-OSINT/1.0" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error("crt " + res.status);
  const rows = (await res.json()) as CrtRow[];
  if (!Array.isArray(rows)) throw new Error("crt bad body");
  return rows;
}

const day = (s: string) => String(s ?? "").slice(0, 10);

// «C=US, O=Let's Encrypt, CN=R11» -> «Let's Encrypt (R11)»
export function issuerShort(dn: string): string {
  const o = /(?:^|,\s*)O=([^,]+)/.exec(dn)?.[1]?.replace(/^"|"$/g, "");
  const cn = /(?:^|,\s*)CN=([^,]+)/.exec(dn)?.[1];
  if (o && cn) return `${o} (${cn})`;
  return o || cn || dn || "неизвестно";
}

export function parseCerts(rows: CrtRow[], domain: string): { certs: Cert[]; names: NameInfo[] } {
  const today = new Date().toISOString().slice(0, 10);
  const seenCert = new Set<number>();
  const certs: Cert[] = [];
  const byName = new Map<string, NameInfo>();

  for (const r of rows) {
    if (seenCert.has(r.id)) continue;
    seenCert.add(r.id);
    const names = Array.from(
      new Set(
        String(r.name_value ?? "")
          .split("\n")
          .map((n) => n.trim().toLowerCase())
          .filter((n) => n === domain || n.endsWith("." + domain) || n === "*." + domain || n.endsWith(".*." + domain)),
      ),
    );
    if (!names.length) continue;
    const c: Cert = {
      id: r.id,
      issuer: issuerShort(r.issuer_name),
      notBefore: day(r.not_before),
      notAfter: day(r.not_after),
      names,
      wildcard: names.some((n) => n.startsWith("*.")),
    };
    certs.push(c);
    for (const raw of names) {
      const name = raw.replace(/^\*\./, "");
      const cur = byName.get(name);
      if (!cur) {
        byName.set(name, { name, firstSeen: c.notBefore, lastSeen: c.notBefore, expired: c.notAfter < today, certs: 1 });
      } else {
        cur.certs++;
        if (c.notBefore < cur.firstSeen) cur.firstSeen = c.notBefore;
        if (c.notBefore > cur.lastSeen) {
          cur.lastSeen = c.notBefore;
          cur.expired = c.notAfter < today;
        } else if (c.notBefore === cur.lastSeen && c.notAfter >= today) cur.expired = false;
      }
    }
  }
  certs.sort((a, b) => (a.notBefore < b.notBefore ? 1 : -1));
  const names = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
  return { certs, names };
}

// Имена, которые часто указывают на служебные или тестовые системы
export const INTERNAL_HINT = /(^|[.-])(dev|test|stage|staging|stg|uat|qa|admin|internal|intranet|vpn|git|gitlab|jenkins|ci|jira|backup|old|beta|demo|sandbox|preprod|api-test|mail|webmail|portal|sso|auth)(\d*)([.-]|$)/i;