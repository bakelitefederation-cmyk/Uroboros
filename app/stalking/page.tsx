"use client";
import { useState, useEffect, useRef } from "react";
import ModuleShell from "../components/ModuleShell";

interface ActivityLog {
  id: string;
  timestamp: string;
  status: "online" | "offline" | "hidden";
  lastSeen: string;
  duration?: string;
}

const STATUS_LABELS: Record<ActivityLog["status"], string> = {
  online: "Онлайн",
  offline: "Офлайн",
  hidden: "Скрыт настройками приватности",
};

const ACTIVITY_TIME_ZONE = "Europe/Amsterdam";

function getAmsterdamTimezoneLabel(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ACTIVITY_TIME_ZONE,
    timeZoneName: "shortOffset",
  }).formatToParts(date);

  const shortParts = new Intl.DateTimeFormat("en-US", {
    timeZone: ACTIVITY_TIME_ZONE,
    timeZoneName: "short",
  }).formatToParts(date);

  const offset = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  const abbr = shortParts.find((p) => p.type === "timeZoneName")?.value ?? "";

  if (abbr && offset) {
    return `${ACTIVITY_TIME_ZONE} (${abbr}, ${offset})`;
  }
  return offset ? `${ACTIVITY_TIME_ZONE} (${offset})` : ACTIVITY_TIME_ZONE;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(1, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min} мин ${sec} сек` : `${sec} сек`;
}

export default function StalkingPage() {
  const [target, setTarget] = useState("");
  const [isTracking, setIsTracking] = useState(false);
  const [fullName, setFullName] = useState<string>("");
  const [currentStatus, setCurrentStatus] = useState<ActivityLog["status"] | null>(null);
  const [lastSeen, setLastSeen] = useState<string>("—");
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const onlineStartRef = useRef<number | null>(null);

  async function fetchStatusOnce(targetValue: string): Promise<boolean> {
    try {
      const res = await fetch("/api/stalking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: targetValue }),
      });

      const json = await res.json().catch(() => null);

      if (!res.ok || !json || json.error) {
        setError(
          typeof json?.detail === "string"
            ? json.detail
            : "Не удалось получить статус пользователя."
        );
        return false;
      }

      const nextStatus: ActivityLog["status"] = json.status;
      const seen: string = json.lastSeen;
      const checkedAt: string = json.checkedAt;

      if (json.fullName) setFullName(json.fullName);
      setCurrentStatus(nextStatus);
      setLastSeen(seen);

      let sessionDuration: string | undefined;
      if (nextStatus === "online" && onlineStartRef.current === null) {
        onlineStartRef.current = Date.now();
      } else if (nextStatus !== "online" && onlineStartRef.current !== null) {
        sessionDuration = formatDuration(Date.now() - onlineStartRef.current);
        onlineStartRef.current = null;
      }

      setLogs((prev) => {
        const last = prev[0];
        if (last && last.status === nextStatus) return prev;
        return [
          {
            id: crypto.randomUUID(),
            timestamp: checkedAt,
            status: nextStatus,
            lastSeen: seen,
            duration: sessionDuration,
          },
          ...prev,
        ];
      });

      return true;
    } catch {
      setError("Ошибка сети при опросе сервера.");
      return false;
    }
  }

  async function startTracking() {
    const value = target.trim();
    if (!value || loading) return;

    setLoading(true);
    setError(null);
    onlineStartRef.current = null;

    const ok = await fetchStatusOnce(value);
    setLoading(false);

    if (!ok) return;

    setIsTracking(true);

    pollRef.current = setInterval(() => {
      fetchStatusOnce(value);
    }, 7000);
  }

  function stopTracking() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    onlineStartRef.current = null;
    setIsTracking(false);
  }

  function buildActivityText(): string {
    const tzLabel = getAmsterdamTimezoneLabel();
    const objectLabel = fullName ? `${fullName} (${target.trim()})` : target.trim();

    const lines = [
      `Часовой пояс: ${tzLabel}`,
      ...(objectLabel ? [`Объект: ${objectLabel}`] : []),
      "",
      ...logs.map((log) => {
        const base = `[${log.timestamp}] ${STATUS_LABELS[log.status]}`;
        return log.duration ? `${base} • сессия: ${log.duration}` : base;
      }),
    ];

    return lines.join("\n").trim();
  }

  async function handleCopyLogs() {
    if (logs.length === 0) return;
    const text = buildActivityText();

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }

      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Не удалось скопировать историю активности в буфер обмена.");
    }
  }

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  return (
    <ModuleShell
      title="Мониторинг Telegram"
      subtitle="Отслеживание статуса онлайн, времени последнего захода и длительности сессий (время: Нидерланды)."
      width="md"
    >
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !isTracking && startTracking()}
          placeholder="@username или ID"
          disabled={isTracking}
          autoComplete="off"
          className="flex-1 min-w-0 bg-black/40 border border-white/15 rounded-lg px-4 py-2.5 outline-none focus:border-[#D4B16A]/70 transition text-sm disabled:opacity-50"
        />

        {!isTracking ? (
          <button
            onClick={startTracking}
            disabled={loading || !target.trim()}
            className="w-full sm:w-auto bg-[#D4B16A] text-black rounded-lg px-5 py-2.5 font-medium disabled:opacity-40 hover:bg-[#E2C98F] active:bg-[#C9A45C] transition"
          >
            {loading ? "..." : "Отслеживать"}
          </button>
        ) : (
          <button
            onClick={stopTracking}
            className="w-full sm:w-auto bg-red-500/20 border border-red-500/40 text-red-200 rounded-lg px-5 py-2.5 font-medium hover:bg-red-500/30 transition"
          >
            Остановить
          </button>
        )}
      </div>

      {error && (
        <div className="mt-6 rounded-lg px-4 py-3 bg-red-500/10 border border-red-500/30">
          <p className="font-bold text-sm">{error}</p>
        </div>
      )}

      {currentStatus && (
        <div
          className={
            "mt-6 rounded-lg px-4 py-3 border " +
            (currentStatus === "online"
              ? "bg-green-500/10 border-green-500/30"
              : currentStatus === "hidden"
              ? "bg-red-500/10 border-red-500/30"
              : "bg-black/40 border-white/15")
          }
        >
          <dl className="space-y-1.5 text-sm">
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Объект</dt>
              <dd className="font-medium break-all text-right">
                {fullName ? `${fullName} (${target})` : target}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Мониторинг</dt>
              <dd className="font-medium text-right">
                {isTracking ? "активен (опрос каждые 7 сек)" : "остановлен"}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Текущий статус</dt>
              <dd className="font-medium text-right">
                {STATUS_LABELS[currentStatus]}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Последний заход (NL)</dt>
              <dd className="font-medium text-right">{lastSeen}</dd>
            </div>
          </dl>

          {logs.length > 0 && (
            <div className="mt-4 pt-3 border-t border-white/10">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs text-gray-400">
                  История активности ({logs.length})
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleCopyLogs}
                    className="text-xs text-[#D4B16A] hover:underline"
                  >
                    {copied ? "Скопировано" : "Копировать"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogs([])}
                    className="text-xs text-[#D4B16A] hover:underline"
                  >
                    Очистить
                  </button>
                </div>
              </div>
              <ul className="space-y-2 text-sm max-h-60 overflow-y-auto pr-1">
                {logs.map((log) => (
                  <li
                    key={log.id}
                    className="flex flex-wrap justify-between gap-x-4 text-xs bg-black/30 rounded px-3 py-2 border border-white/5"
                  >
                    <span className="text-gray-400">{log.timestamp}</span>
                    <span className="font-medium">
                      {STATUS_LABELS[log.status]}
                      {log.duration ? ` • сессия: ${log.duration}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </ModuleShell>
  );
}
```[cite: 1, 2]

### Что получится в буфере обмена

```text
Часовой пояс: Europe/Amsterdam (CET, GMT+1)
Объект: Имя (@username)

[06.12.2026, 20:53:00] Онлайн
[06.12.2026, 20:51:10] Офлайн • сессия: 1 мин 50 сек
```[cite: 1, 2]
