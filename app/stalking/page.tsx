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

export default function StalkingPage() {
  const [target, setTarget] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [isTracking, setIsTracking] = useState(false);
  const [currentStatus, setCurrentStatus] = useState<ActivityLog["status"] | null>(null);
  const [lastSeen, setLastSeen] = useState<string>("—");
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<NodeJS.Timeout | null>(null);

  async function startTracking() {
    const value = target.trim();
    if (!value || loading) return;

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/stalking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          target: value,
          apiId: apiId.trim() || undefined,
          apiHash: apiHash.trim() || undefined,
        }),
      });

      const json = await res.json().catch(() => null);

      if (!res.ok || json?.error) {
        setError(
          typeof json?.detail === "string"
            ? json.detail
            : "Не удалось запустить трекер. Проверьте @username или настройки API."
        );
        return;
      }

      const now = new Date().toLocaleString("ru-RU");
      const initialStatus: ActivityLog["status"] = json?.status ?? "offline";
      const seen = json?.lastSeen ?? now;

      setIsTracking(true);
      setCurrentStatus(initialStatus);
      setLastSeen(seen);
      setLogs([
        {
          id: crypto.randomUUID(),
          timestamp: now,
          status: initialStatus,
          lastSeen: seen,
        },
      ]);

      // Периодический опрос статуса с бэкенда
      pollRef.current = setInterval(async () => {
        try {
          const statusRes = await fetch(`/api/stalking?target=${encodeURIComponent(value)}`);
          const statusJson = await statusRes.json().catch(() => null);
          if (statusRes.ok && statusJson && !statusJson.error) {
            const checkTime = new Date().toLocaleString("ru-RU");
            const nextStatus: ActivityLog["status"] = statusJson.status;
            const nextSeen: string = statusJson.lastSeen ?? checkTime;

            setCurrentStatus(nextStatus);
            setLastSeen(nextSeen);

            setLogs((prev) => {
              const last = prev[0];
              if (last && last.status === nextStatus) return prev;
              return [
                {
                  id: crypto.randomUUID(),
                  timestamp: checkTime,
                  status: nextStatus,
                  lastSeen: nextSeen,
                  duration: statusJson.duration,
                },
                ...prev,
              ];
            });
          }
        } catch {
          // Игнорируем единичные сетевые сбои при поллинге
        }
      }, 5000);
    } catch {
      setError("Ошибка запроса. Убедитесь, что эндпоинт /api/stalking активен.");
    } finally {
      setLoading(false);
    }
  }

  async function stopTracking() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    setIsTracking(false);

    try {
      await fetch("/api/stalking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", target: target.trim() }),
      });
    } catch {
      // Игнорируем ошибку при остановке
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
      subtitle="Отслеживание статуса онлайн, времени последнего захода и длительности сессий пользователя."
      width="md"
    >
      {/* Основная строка ввода цели */}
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

      {/* Дополнительные поля для API ключей (если не заданы в .env.local) */}
      <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="text"
          value={apiId}
          onChange={(e) => setApiId(e.target.value)}
          placeholder="API ID (опционально)"
          disabled={isTracking}
          autoComplete="off"
          className="w-full bg-black/40 border border-white/15 rounded-lg px-4 py-2 outline-none focus:border-[#D4B16A]/70 transition text-sm disabled:opacity-50"
        />
        <input
          type="password"
          value={apiHash}
          onChange={(e) => setApiHash(e.target.value)}
          placeholder="API Hash (опционально)"
          disabled={isTracking}
          autoComplete="off"
          className="w-full bg-black/40 border border-white/15 rounded-lg px-4 py-2 outline-none focus:border-[#D4B16A]/70 transition text-sm disabled:opacity-50"
        />
      </div>

      {/* Плашка ошибки */}
      {error && (
        <div className="mt-6 rounded-lg px-4 py-3 bg-red-500/10 border border-red-500/30">
          <p className="font-bold text-sm">{error}</p>
        </div>
      )}

      {/* Карточка текущего состояния и логов */}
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
              <dd className="font-medium break-all text-right">{target}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Мониторинг</dt>
              <dd className="font-medium text-right">
                {isTracking ? "активен" : "остановлен"}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Текущий статус</dt>
              <dd className="font-medium text-right">
                {STATUS_LABELS[currentStatus]}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4">
              <dt className="text-gray-400">Последний заход</dt>
              <dd className="font-medium text-right">{lastSeen}</dd>
            </div>
          </dl>

          {/* Журнал смен статуса */}
          {logs.length > 0 && (
            <div className="mt-4 pt-3 border-t border-white/10">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs text-gray-400">История активности ({logs.length})</span>
                <button
                  type="button"
                  onClick={() => setLogs([])}
                  className="text-xs text-[#D4B16A] hover:underline"
                >
                  Очистить
                </button>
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
