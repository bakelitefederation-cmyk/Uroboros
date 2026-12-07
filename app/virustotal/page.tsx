"use client";
import { useState } from "react";
import Link from "next/link";
import ModuleShell from "../components/ModuleShell";
import { Row } from "../components/DomainTool";
import { addToCase, nodeId, parseEntity } from "../lib/case";
import type { CaseEdge, CaseNode } from "../lib/case";
import type { FeedSource, FeedStatus, LinkCheckResult, UrlCheck, Verdict } from "../lib/blocklists";

type Stats = {
  harmless: number;
  malicious: number;
  suspicious: number;
  undetected: number;
  timeout: number;
};

type ScanResult = {
  url: string;
  stats: Stats;
  cached: boolean;
};

const STOP_TEXT: Record<string, string> = {
  blocked: "Дальше ссылка ведёт на внутренний или неподдерживаемый адрес — туда сервер не ходил.",
  unreachable: "Один из адресов цепочки не ответил, дальше пройти не удалось.",
  too_many: "Слишком много переходов — проверка остановлена на 10-м.",
  loop: "Ссылки ходят по кругу.",
  deadline: "Цепочка слишком долго раскручивалась — проверка остановлена.",
};

const SOURCES: { id: FeedSource; label: string; hint: string }[] = [
  { id: "phishtank", label: "PhishTank", hint: "фишинговые сайты" },
  { id: "urlhaus", label: "URLhaus", hint: "адреса с вредоносными файлами" },
];

const STATUS_LABEL: Record<FeedStatus, string> = {
  listed: "Найдена в базе",
  suspicious: "Есть подозрение",
  clean: "Не найдена",
  unavailable: "Не удалось проверить",
  not_configured: "Не подключено",
};
const STATUS_COLOR: Record<FeedStatus, string> = {
  listed: "text-red-400",
  suspicious: "text-yellow-400",
  clean: "text-green-400",
  unavailable: "text-gray-400",
  not_configured: "text-gray-400",
};
// От лучшего к худшему: если хоть один адрес не проверен, нельзя писать «не найдена»
const ORDER: FeedStatus[] = ["clean", "not_configured", "unavailable", "suspicious", "listed"];

function aggregate(checks: UrlCheck[], src: FeedSource) {
  let worst: FeedStatus = "clean";
  for (const c of checks) if (ORDER.indexOf(c[src].status) > ORDER.indexOf(worst)) worst = c[src].status;
  return {
    status: worst,
    findings: checks.filter((c) => c[src].status === "listed" || c[src].status === "suspicious"),
    problem: checks.map((c) => c[src]).find((r) => r.status === "unavailable" || r.status === "not_configured")?.detail,
    notes: [...new Set(checks.flatMap((c) => c[src].notes ?? []))],
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

const BANNER: Record<Verdict, { cls: string; title: string; text: string }> = {
  danger: {
    cls: "bg-red-500/10 border-red-500/30",
    title: "⚠ Обнаружена угроза",
    text: "Не открывайте эту ссылку и не вводите на ней данные.",
  },
  warning: {
    cls: "bg-yellow-500/10 border-yellow-500/30",
    title: "⚠ Есть подозрения",
    text: "Часть источников сочла ссылку подозрительной. Лучше не переходить по ней.",
  },
  clean: {
    cls: "bg-green-500/10 border-green-500/30",
    title: "✓ Угроз в проверенных источниках не найдено",
    text: "Это не гарантия безопасности: свежий фишинг появляется в базах с задержкой.",
  },
  unknown: {
    cls: "bg-white/[0.04] border-white/15",
    title: "Проверить не удалось",
    text: "Ни один источник не дал ответа — считать ссылку безопасной нельзя.",
  },
};

export default function LinkCheck() {
  const [url, setUrl] = useState("");
  const [link, setLink] = useState<LinkCheckResult | null>(null);
  const [linkLoading, setLinkLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vt, setVt] = useState<ScanResult | null>(null);
  const [vtLoading, setVtLoading] = useState(false);
  const [vtError, setVtError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function check() {
    setError(null);
    setLink(null);
    setVt(null);
    setVtError(null);
    setAdded(null);

    // Шаг 1: раскрутка ссылки и базы фишинга — быстро
    let scanUrl = "";
    setLinkLoading(true);
    try {
      const res = await fetch("/api/link-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.error) {
        setError(data?.detail || "Не удалось выполнить проверку. Попробуйте позже.");
        return;
      }
      setLink(data as LinkCheckResult);
      scanUrl = (data as LinkCheckResult).expansion.finalUrl;
    } catch {
      setError("Ошибка запроса. Попробуйте ещё раз.");
      return;
    } finally {
      setLinkLoading(false);
    }

    // Шаг 2: VirusTotal сканирует конечный адрес — для короткой ссылки проверять саму «обёртку» бессмысленно
    setVtLoading(true);
    try {
      const res = await fetch("/api/virustotal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: scanUrl }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setVtError(data?.detail || "VirusTotal не ответил. Попробуйте позже.");
        return;
      }
      setVt((await res.json()) as ScanResult);
    } catch {
      setVtError("Ошибка запроса к VirusTotal.");
    } finally {
      setVtLoading(false);
    }
  }

  function addCase() {
    if (!link) return;
    const hops = link.expansion.chain.filter((h) => !h.blocked).map((h) => hostOf(h.url));
    const hosts = hops.filter((h, i) => hops.indexOf(h) === i);
    const nodes: Omit<CaseNode, "ts">[] = [];
    const edges: CaseEdge[] = [];
    let prev: string | null = null;
    for (const host of hosts) {
      const e = parseEntity(host);
      const id = nodeId(e.type, e.value);
      nodes.push({ id, type: e.type, value: e.value, source: "link-check" });
      if (prev) edges.push({ from: prev, to: id, label: "редирект" });
      prev = id;
    }
    if (prev && (link.verdict === "danger" || link.verdict === "warning")) {
      const value = `${link.verdict === "danger" ? "Угроза" : "Подозрение"} (базы фишинга): ${hosts[hosts.length - 1]}`;
      const id = nodeId("note", value);
      nodes.push({ id, type: "note", value, source: "link-check" });
      edges.push({ from: prev, to: id, label: "вердикт" });
    }
    const n = addToCase(nodes, edges);
    setAdded(n > 0 ? `Добавлено объектов: ${n}` : "Всё это уже в деле");
  }

  const vtVerdict: Verdict | null = vt ? (vt.stats.malicious > 0 ? "danger" : vt.stats.suspicious > 0 ? "warning" : "clean") : null;
  const finished = !!link && !vtLoading;
  const overall: Verdict | null = !finished
    ? null
    : link!.verdict === "danger" || vtVerdict === "danger"
    ? "danger"
    : link!.verdict === "warning" || vtVerdict === "warning"
    ? "warning"
    : link!.verdict === "clean" || vtVerdict === "clean"
    ? "clean"
    : "unknown";

  const exp = link?.expansion;
  const finalHost = exp ? hostOf(exp.finalUrl) : "";
  const redirected = !!exp && exp.chain.filter((h) => !h.blocked).length > 1;

  return (
    <ModuleShell
      title="Проверка ссылки"
      subtitle="Раскрывает короткие ссылки, сверяет адрес с PhishTank и URLhaus и сканирует его в VirusTotal (70+ антивирусных движков)"
      width="xl"
    >
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !linkLoading && !vtLoading && url.trim() && check()}
          placeholder="https://bit.ly/abc123"
          autoComplete="off"
          autoCapitalize="none"
          className="flex-1 min-w-0 bg-black/40 border border-white/15 rounded-lg px-4 py-2.5 outline-none focus:border-[#D4B16A]/70 transition text-sm"
        />
        <button
          onClick={check}
          disabled={linkLoading || vtLoading || !url.trim()}
          className="w-full sm:w-auto bg-[#D4B16A] text-black rounded-lg px-5 py-2.5 font-medium disabled:opacity-40 hover:bg-[#E2C98F] active:bg-[#C9A45C] transition"
        >
          {linkLoading ? "Раскрываю..." : vtLoading ? "Сканирую..." : "Проверить"}
        </button>
      </div>

      {linkLoading && <p className="text-xs text-gray-400 mt-3 text-center">Проходим по цепочке переходов и сверяем с базами…</p>}

      {error && (
        <div className="mt-6 rounded-lg px-4 py-3 bg-red-500/10 border border-red-500/30">
          <p className="font-bold text-sm">{error}</p>
        </div>
      )}

      {overall && (
        <div className={"mt-6 rounded-lg px-4 py-3 border " + BANNER[overall].cls}>
          <p className="font-bold text-sm">{BANNER[overall].title}</p>
          <p className="text-xs text-gray-300 mt-1">{BANNER[overall].text}</p>
        </div>
      )}

      {link && exp && (
        <div className="mt-4 space-y-3">
          {/* Куда ведёт ссылка */}
          <div className="rounded-lg border border-white/10 bg-black/30 px-4 py-3">
            <p className="text-sm font-semibold">Куда ведёт ссылка</p>
            {redirected ? (
              <p className="text-sm mt-1">
                {link.shortener ? "Сервис сокращения ссылок. " : ""}Конечный адрес: <span className="font-semibold break-all">{finalHost}</span>
              </p>
            ) : (
              <p className="text-sm mt-1 text-gray-300">
                Переадресации нет{link.shortener ? ", хотя адрес похож на сокращатель" : ""}: ссылка открывается как есть.
              </p>
            )}
            <ol className="mt-2 space-y-1">
              {exp.chain.map((h, i) => (
                <li key={i} className="text-sm break-all">
                  <span className="text-gray-500">{i + 1}.</span> <span className="text-gray-400">{h.status ?? "—"}</span> {h.url}
                  {h.via === "meta" && <span className="ml-2 text-xs text-gray-500">(через HTML-страницу)</span>}
                  {h.blocked && <span className="ml-2 text-xs text-yellow-400">(не открывался: внутренний или неподдерживаемый адрес)</span>}
                </li>
              ))}
            </ol>
            {STOP_TEXT[exp.stopped] && <p className="text-xs text-yellow-400 mt-2">{STOP_TEXT[exp.stopped]}</p>}
            {exp.finalUrl !== link.input && (
              <p className="text-xs text-gray-500 mt-2">В VirusTotal отправлен конечный адрес, а не исходная ссылка.</p>
            )}
          </div>

          {/* Базы фишинга */}
          <div className="rounded-lg border border-white/10 bg-black/30 px-4 py-3">
            <p className="text-sm font-semibold">Базы фишинга и вредоносных адресов</p>
            <p className="text-xs text-gray-500">Проверено адресов из цепочки: {link.checks.length}</p>
            <div className="mt-1">
              {SOURCES.map((s) => {
                const a = aggregate(link.checks, s.id);
                return (
                  <div key={s.id} className="border-b border-white/[0.06] last:border-0 py-1.5">
                    <Row label={`${s.label} — ${s.hint}`}>
                      <span className={STATUS_COLOR[a.status]}>{STATUS_LABEL[a.status]}</span>
                    </Row>
                    {a.findings.map((c) => (
                      <div key={c.url} className="text-xs text-gray-300 pb-1 break-all">
                        {c.url}
                        {c[s.id].detail && <> — {c[s.id].detail}</>}
                        {c[s.id].link && (
                          <>
                            {" "}
                            <a href={c[s.id].link} target="_blank" rel="noopener noreferrer" className="underline hover:text-[#D4B16A]">
                              запись в базе
                            </a>
                          </>
                        )}
                      </div>
                    ))}
                    {a.status !== "listed" && a.status !== "suspicious" && a.problem && (
                      <p className="text-xs text-gray-400 pb-1">{a.problem}</p>
                    )}
                    {a.notes.map((n, i) => (
                      <p key={i} className="text-xs text-gray-500 pb-1">{n}</p>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>

          {/* VirusTotal */}
          <div className="rounded-lg border border-white/10 bg-black/30 px-4 py-3">
            <p className="text-sm font-semibold">VirusTotal</p>
            {vtLoading && <p className="text-xs text-gray-400 mt-1">Сканирование может занять до 20 секунд, если адрес проверяется впервые…</p>}
            {vtError && <p className="text-sm text-yellow-400 mt-1">{vtError}</p>}
            {vt && (
              <div className="mt-1">
                <Row label="Вредоносный"><span className={vt.stats.malicious > 0 ? "text-red-400" : ""}>{vt.stats.malicious}</span></Row>
                <Row label="Подозрительный"><span className={vt.stats.suspicious > 0 ? "text-yellow-400" : ""}>{vt.stats.suspicious}</span></Row>
                <Row label="Безопасный">{vt.stats.harmless}</Row>
                <Row label="Не определено">{vt.stats.undetected}</Row>
                {vt.cached && <p className="text-xs text-gray-500 mt-2">Результат из предыдущего сканирования VirusTotal</p>}
              </div>
            )}
          </div>

          <p className="text-xs text-gray-500">
            Адреса из цепочки передаются в PhishTank, URLhaus и VirusTotal, поэтому не проверяйте здесь ссылки с личными токенами. Сервер ходит
            по цепочке сам, но страницы не исполняет.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              onClick={addCase}
              className="rounded-lg border border-[#D4B16A]/50 bg-[#D4B16A]/10 px-4 py-2 text-sm font-medium text-[#D4B16A] hover:bg-[#D4B16A]/20 transition-colors"
            >
              Добавить в дело
            </button>
            {added && (
              <span className="text-sm text-gray-300">
                {added}.{" "}
                <Link href="/case" className="underline hover:text-[#D4B16A]">Открыть дело</Link>
              </span>
            )}
          </div>

          {!redirected || !finalHost.includes(".") ? null : (
            <div className="border-t border-white/10 pt-4">
              <p className="text-sm text-gray-400">Изучить конечный домен:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {[
                  { href: "/rdap", label: "Регистрация домена" },
                  { href: "/dns", label: "DNS-записи" },
                  { href: "/site-check", label: "Проверка сайта" },
                ].map((t) => (
                  <Link
                    key={t.href}
                    href={`${t.href}?d=${encodeURIComponent(finalHost)}`}
                    className="rounded-full border border-white/15 px-4 py-2 text-sm hover:border-[#D4B16A]/60 hover:text-[#D4B16A] transition-colors"
                  >
                    {t.label}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </ModuleShell>
  );
}