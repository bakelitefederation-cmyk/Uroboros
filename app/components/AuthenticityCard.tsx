import type { Authenticity, Level } from "../lib/authenticity";

const HEAD = {
  suspicious: { cls: "bg-yellow-500/10 border-yellow-500/30", title: "Есть признаки вмешательства" },
  no_flags: { cls: "bg-green-500/10 border-green-500/30", title: "Противоречий в метаданных не найдено" },
  inconclusive: { cls: "bg-white/5 border-white/10", title: "Данных недостаточно для оценки" },
} as const;

const DOT: Record<Level, string> = {
  bad: "bg-red-400",
  warn: "bg-yellow-400",
  info: "bg-gray-400",
  ok: "bg-green-400",
};

export default function AuthenticityCard({ data }: { data: Authenticity }) {
  const h = HEAD[data.verdict];
  return (
    <div className={`rounded-lg px-4 py-3 border ${h.cls}`}>
      <p className="text-sm font-bold">{h.title}</p>
      {data.signals.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {data.signals.map((s, i) => (
            <li key={i} className="flex gap-2 text-xs text-gray-200">
              <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[s.level]}`} aria-hidden="true" />
              <span>{s.text}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[11px] leading-snug text-gray-400">
        Это эвристика, не доказательство. Метаданные легко стереть или подделать, поэтому отсутствие признаков не означает подлинность.
      </p>
    </div>
  );
}
