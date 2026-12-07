"use client";
import { useState } from "react";
import Link from "next/link";
import ModuleShell from "../components/ModuleShell";
import type { IpReputation, RepSource, RepStatus, RepVerdict } from "../lib/ip-reputation";

const HEAD: Record<RepVerdict, { cls: string; title: string; text: string }> = {
  danger: {
    cls: "bg-red-500/10 border-red-500/30",
    title: "Адрес в нескольких списках нарушителей",
    text: "Несколько независимых источников отмечают этот IP. С него, вероятно, рассылали спам, сканировали сети или атаковали сайты.",
  },
  warning: {
    cls: "bg-yellow-500/10 border-yellow-500/30",
    title: "Есть признаки плохой репутации",
    text: "Адрес найден в одном из источников или относится к анонимайзеру. Это повод присмотреться, но не вывод.",
  },
  clean: {
    cls: "bg-green-500/10 border-green-500/30",
    title: "В проверенных источниках адрес не найден",
    text: "Это не гарантия безопасности: новые адреса в списки попадают с задержкой.",
  },
  unknown: {
    cls: "bg-white/5 border-white/10",
    title: "Проверить не удалось",
    text: "Ни один источник не ответил, поэтому сказать «чисто» или «плохо» нельзя. Попробуйте позже.",
  },
};

const STATUS: Record<RepStatus, { label: string; dot: string }> = {
  listed: { label: "найден", dot: "bg-red-400" },
  suspicious: { label: "подозрительно", dot: "bg-yellow-400" },
  clean: { label: "не найден", dot: "bg-green-400" },
  unavailable: { label: "не ответил", dot: "bg-gray-500" },
  not_configured: { label: "не настроен", dot: "bg-gray-600" },
  not_applicable: { label: "не применимо", dot: "bg-gray-600" },
};

const CATEGORY: Record<RepSource["category"], string> = {
  spam: "Спам",
  abuse: "Атаки и вредоносная активность",
  anonymizer: "Анонимайзеры",
};

export default function IpReputationPage() {
  const [ip, setIp] = useState("");
  const [data, setData] = useState<IpReputation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    const value = ip.trim();
    if (!value || loading) return;
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const res = await fetch("/api/ip-reputation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip: value }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.error) {
        setError(typeof json?.detail === "string" ? json.detail : "Не удалось проверить IP. Попробуйте ещё раз.");
        return;
      }
      setData(json as IpReputation);
    } catch {
      setError("Ошибка запроса. Попробуйте ещё раз.");
    } finally {
      setLoading(false);
    }
  }

  const head = data ? HEAD[data.verdict] : null;
  const answered = data ? data.sources.filter((s) => s.status === "listed" || s.status === "suspicious" || s.status === "clean").length : 0;
  const total = data ? data.sources.filter((s) => s.status !== "not_configured" && s.status !== "not_applicable").length : 0;
  const groups = data
    ? (["spam", "abuse", "anonymizer"] as const).map((c) => ({ c, items: data.sources.filter((s) => s.category === c) })).filter((g) => g.items.length)
    : [];

  return (
    <ModuleShell
      title="Репутация IP"
      subtitle="Есть ли адрес в списках спамеров, атакующих и узлов Tor. Один адрес часто делят многие пользователи, поэтому это повод для проверки, а не обвинение."
      width="lg"
    >
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          value={ip}
          onChange={(e) => setIp(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && check()}
          placeholder="напр. 185.220.101.1"
          autoComplete="off"
          className="flex-1 min-w-0 bg-black/40 border border-white/15 rounded-lg px-4 py-2.5 outline-none focus:border-[#D4B16A]/70 transition text-sm"
        />
        <button
          onClick={check}
          disabled={loading || !ip.trim()}
          className="w-full sm:w-auto bg-[#D4B16A] text-black rounded-lg px-5 py-2.5 font-medium disabled:opacity-40 hover:bg-[#E2C98F] active:bg-[#C9A45C] transition"
        >
          {loading ? "Проверяю…" : "Проверить"}
        </button>
      </div>

      {error && (
        <div className="mt-6 rounded-lg px-4 py-3 bg-red-500/10 border border-red-500/30">
          <p className="font-bold text-sm">{error}</p>
        </div>
      )}

      {data && head && (
        <div className="mt-6 space-y-4">
          <div className={`rounded-lg px-4 py-3 border ${head.cls}`}>
            <p className="text-sm font-bold">{head.title}</p>
            <p className="mt-1 text-xs text-gray-300 leading-relaxed">{head.text}</p>
            <p className="mt-2 text-xs text-gray-400">
              {data.ip}: ответили источников {answered} из {total}.
            </p>
          </div>

          {groups.map((g) => (
            <div key={g.c} className="rounded-lg border border-white/10 bg-black/30 px-4 py-3">
              <p className="text-sm font-semibold">{CATEGORY[g.c]}</p>
              <ul className="mt-2 divide-y divide-white/[0.06]">
                {g.items.map((s) => {
                  const st = STATUS[s.status];
                  return (
                    <li key={s.id} className="py-2">
                      <div className="flex items-center justify-between gap-3">
                        <span className="flex items-center gap-2 text-sm">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${st.dot}`} aria-hidden="true" />
                          {s.link ? (
                            <a href={s.link} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-[#D4B16A]">
                              {s.name}
                            </a>
                          ) : (
                            s.name
                          )}
                        </span>
                        <span className="text-xs text-gray-400 shrink-0">{st.label}</span>
                      </div>
                      {s.detail && <p className="mt-0.5 pl-4 text-xs text-gray-400 leading-snug">{s.detail}</p>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          {data.notes.length > 0 && (
            <div className="rounded-lg border border-white/10 bg-black/30 px-4 py-3">
              <p className="text-sm font-semibold">О сети</p>
              <ul className="mt-2 space-y-1.5">
                {data.notes.map((n, i) => (
                  <li key={i} className="text-xs text-gray-300 leading-snug">
                    {n}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-[11px] leading-snug text-gray-400">
            Статус «не ответил» не означает «чисто»: источник просто не дал ответ. Внутри мобильных сетей, офисов и VPN один адрес используют многие люди, поэтому
            метка на адресе не говорит о конкретном человеке. Геолокацию и провайдера смотрите в модуле{" "}
            <Link href="/ip" className="underline underline-offset-2 hover:text-[#D4B16A]">
              IP-анализ
            </Link>
            .
          </p>
        </div>
      )}
    </ModuleShell>
  );
}
