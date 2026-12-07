"use client";
import DomainTool, { Row } from "../components/DomainTool";

type Cert = { id: number; issuer: string; notBefore: string; notAfter: string; names: string[]; more: number };
type Name = { name: string; firstSeen: string; lastSeen: string; expired: boolean };

function Names({ title, hint, items }: { title: string; hint: string; items: Name[] }) {
  if (!items.length) return null;
  return (
    <div className="mt-4 rounded-lg border border-white/10 bg-black/30 px-4 py-3">
      <p className="text-sm font-semibold">{title} ({items.length})</p>
      <p className="mt-0.5 text-xs text-gray-400">{hint}</p>
      <ul className="mt-2 divide-y divide-white/[0.06]">
        {items.map((n) => (
          <li key={n.name} className="flex flex-wrap items-center justify-between gap-x-4 py-1.5">
            <span className="text-sm break-all">{n.name}</span>
            <span className="text-xs text-gray-400">{n.firstSeen} — {n.lastSeen}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function Report({ d }: { d: any }) {
  if (!d.certCount) {
    return <div className="rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-gray-300">Для {d.domain} сертификатов в журналах не нашлось.</div>;
  }
  const maxYear = Math.max(...d.perYear.map((y: { count: number }) => y.count), 1);
  return (
    <div>
      <div className="rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-3">
        <dl>
          <Row label="Сертификатов в журналах">{d.certCount}{d.truncated ? " (списки ниже сокращены)" : ""}</Row>
          <Row label="Первый выпуск">{d.firstIssued ?? "—"}</Row>
          <Row label="Последний выпуск">{d.lastIssued ?? "—"}</Row>
          <Row label="Wildcard (*.домен)">{d.wildcard ? "есть" : "нет"}</Row>
          <Row label="Уникальных имён">{d.namesTotal}</Row>
        </dl>
      </div>

      <div className="mt-4 rounded-lg border border-white/10 bg-black/30 px-4 py-3">
        <p className="text-sm font-semibold">Кто выпускал</p>
        <ul className="mt-2 space-y-1">
          {d.issuers.slice(0, 6).map((i: { name: string; count: number }) => (
            <li key={i.name} className="flex justify-between gap-3 text-sm"><span className="break-all">{i.name}</span><span className="text-gray-400">{i.count}</span></li>
          ))}
        </ul>
        <p className="mt-4 text-sm font-semibold">Выпуски по годам</p>
        <ul className="mt-2 space-y-1">
          {d.perYear.map((y: { year: string; count: number }) => (
            <li key={y.year} className="flex items-center gap-3 text-sm">
              <span className="w-10 text-gray-400">{y.year}</span>
              <span className="h-2 rounded bg-[#D4B16A]/70" style={{ width: `${Math.max(4, (y.count / maxYear) * 70)}%` }} />
              <span className="text-gray-400">{y.count}</span>
            </li>
          ))}
        </ul>
      </div>

      <Names title="Старые имена" hint="Последний сертификат уже истёк: имя, возможно, больше не используется. Это стоит проверить в Веб-архиве." items={d.oldNames} />
      <Names title="Служебные по названию" hint="В названии есть dev, admin, vpn и подобное. Это подсказка, а не доказательство того, что система служебная." items={d.internalNames} />

      <details className="mt-4 rounded-lg border border-white/10 bg-black/30 px-4 py-3">
        <summary className="cursor-pointer text-sm font-semibold">Последние сертификаты ({d.certs.length})</summary>
        <ul className="mt-2 divide-y divide-white/[0.06]">
          {d.certs.map((c: Cert) => (
            <li key={c.id} className="py-2 text-sm">
              <div className="flex flex-wrap justify-between gap-x-4"><span>{c.notBefore} — {c.notAfter}</span><a className="text-xs text-gray-400 hover:text-[#D4B16A]" target="_blank" rel="noreferrer" href={`https://crt.sh/?id=${c.id}`}>crt.sh #{c.id}</a></div>
              <div className="text-xs text-gray-400 break-all">{c.issuer}</div>
              <div className="text-xs break-all">{c.names.join(", ")}{c.more ? ` и ещё ${c.more}` : ""}</div>
            </li>
          ))}
        </ul>
      </details>

      <p className="mt-4 text-xs text-gray-500">Журналы показывают только публично выпущенные сертификаты. Внутренние системы с частными сертификатами и имена под wildcard в них не видны.</p>
    </div>
  );
}

export default function Page() {
  return (
    <DomainTool
      title="Сертификаты (CT)"
      subtitle="История выпуска SSL-сертификатов из публичных журналов Certificate Transparency: когда, кем и для каких имён, включая старые поддомены."
      endpoint="/api/certs"
      current="certs"
      render={(d) => <Report d={d} />}
    />
  );
}