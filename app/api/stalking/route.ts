import { NextRequest, NextResponse } from "next/server";
import { spawn, ChildProcess } from "child_process";
import path from "path";

interface TrackerState {
  process: ChildProcess | null;
  status: "online" | "offline" | "hidden";
  lastSeen: string;
  duration?: string;
  error?: string;
}

// Храним активные процессы в памяти сервера (переживает hot-reload в dev-режиме)
const globalForTrackers = global as unknown as {
  trackers?: Map<string, TrackerState>;
};
const trackers = globalForTrackers.trackers ?? new Map<string, TrackerState>();
if (process.env.NODE_ENV !== "production") {
  globalForTrackers.trackers = trackers;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action, target, apiId, apiHash } = body;

    if (!target || typeof target !== "string") {
      return NextResponse.json(
        { error: true, detail: "Не указан @username или ID цели." },
        { status: 400 }
      );
    }

    const cleanTarget = target.trim();

    // Остановка отслеживания
    if (action === "stop") {
      const existing = trackers.get(cleanTarget);
      if (existing?.process) {
        existing.process.kill("SIGTERM");
      }
      trackers.delete(cleanTarget);
      return NextResponse.json({ ok: true, status: "stopped" });
    }

    // Запуск отслеживания
    if (action === "start") {
      // Если уже запущен для этой цели — перезапускаем
      const existing = trackers.get(cleanTarget);
      if (existing?.process) {
        existing.process.kill("SIGTERM");
      }

      // Путь к вашему Python-скрипту в корне проекта (папка scripts/tg_stalker.py)
      const scriptPath = path.join(process.cwd(), "scripts", "tg_stalker.py");
      const pythonBin = process.platform === "win32" ? "python" : "python3";

      const env = {
        ...process.env,
        TG_TARGET: cleanTarget,
        ...(apiId ? { TG_API_ID: String(apiId) } : {}),
        ...(apiHash ? { TG_API_HASH: String(apiHash) } : {}),
      };

      const child = spawn(pythonBin, ["-u", scriptPath], { env });

      const state: TrackerState = {
        process: child,
        status: "offline",
        lastSeen: new Date().toLocaleString("ru-RU"),
      };
      trackers.set(cleanTarget, state);

      // Читаем JSON-строки, которые Python-скрипт печатает через print(..., flush=True)
      child.stdout.on("data", (chunk: Buffer) => {
        const lines = chunk.toString().split("\n").filter(Boolean);
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.status) state.status = parsed.status;
            if (parsed.lastSeen) state.lastSeen = parsed.lastSeen;
            if (parsed.duration) state.duration = parsed.duration;
            if (parsed.error) state.error = parsed.error;
          } catch {
            // Игнорируем не-JSON логи
          }
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        const errText = chunk.toString().trim();
        if (errText) {
          state.error = errText;
        }
      });

      child.on("close", () => {
        const current = trackers.get(cleanTarget);
        if (current && current.process === child) {
          current.process = null;
        }
      });

      return NextResponse.json({
        ok: true,
        status: state.status,
        lastSeen: state.lastSeen,
      });
    }

    return NextResponse.json(
      { error: true, detail: "Неизвестное действие." },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: true, detail: err instanceof Error ? err.message : "Ошибка сервера." },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  const target = req.nextUrl.searchParams.get("target")?.trim();

  if (!target) {
    return NextResponse.json(
      { error: true, detail: "Не указан параметр target." },
      { status: 400 }
    );
  }

  const state = trackers.get(target);
  if (!state) {
    return NextResponse.json(
      { error: true, detail: "Трекер для этой цели не активен." },
      { status: 404 }
    );
  }

  if (state.error && !state.process) {
    return NextResponse.json(
      { error: true, detail: state.error },
      { status: 500 }
    );
  }

  return NextResponse.json({
    status: state.status,
    lastSeen: state.lastSeen,
    duration: state.duration,
  });
}
