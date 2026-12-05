import { NextRequest, NextResponse } from "next/server";
import { TelegramClient, Api, sessions } from "telegram";

const { StringSession } = sessions;

function formatAmsterdamTime(unixSeconds?: number): string {
  const date = unixSeconds ? new Date(unixSeconds * 1000) : new Date();
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Amsterdam",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

export async function POST(req: NextRequest) {
  let client: TelegramClient | null = null;

  try {
    const body = await req.json();
    const rawTarget = String(body?.target ?? "").trim();

    const apiId = Number(String(process.env.TG_API_ID || "").trim());
    const apiHash = String(process.env.TG_API_HASH || "").trim();
    const sessionStr = String(process.env.TG_SESSION || "")
      .replace(/[\s"'`]/g, "")
      .trim();

    if (!rawTarget) {
      return NextResponse.json(
        { error: true, detail: "Укажите @username цели." },
        { status: 400 }
      );
    }

    if (!apiId || !apiHash || !sessionStr) {
      return NextResponse.json(
        {
          error: true,
          detail:
            "На сервере не настроены секреты TG_API_ID, TG_API_HASH или TG_SESSION.",
        },
        { status: 500 }
      );
    }

    const stringSession = new StringSession(sessionStr);
    client = new TelegramClient(stringSession, apiId, apiHash, {
      connectionRetries: 2,
    });

    await client.connect();

    const lookupTarget = /^\d+$/.test(rawTarget) ? Number(rawTarget) : rawTarget;
    const entity = await client.getEntity(lookupTarget);

    if (!(entity instanceof Api.User)) {
      return NextResponse.json(
        { error: true, detail: "Указанный объект не является пользователем." },
        { status: 400 }
      );
    }

    const userStatus = entity.status;
    let status: "online" | "offline" | "hidden" = "hidden";
    let lastSeen = formatAmsterdamTime();

    if (userStatus instanceof Api.UserStatusOnline) {
      status = "online";
      lastSeen = "в сети прямо сейчас";
    } else if (userStatus instanceof Api.UserStatusOffline) {
      status = "offline";
      lastSeen = formatAmsterdamTime(userStatus.wasOnline);
    } else {
      status = "hidden";
      if (userStatus instanceof Api.UserStatusRecently) {
        lastSeen = "был(а) недавно";
      } else if (userStatus instanceof Api.UserStatusLastWeek) {
        lastSeen = "был(а) на этой неделе";
      } else if (userStatus instanceof Api.UserStatusLastMonth) {
        lastSeen = "был(а) в этом месяце";
      } else {
        lastSeen = "скрыто настройками";
      }
    }

    const fullName =
      [entity.firstName, entity.lastName].filter(Boolean).join(" ") || rawTarget;

    return NextResponse.json({
      ok: true,
      fullName,
      status,
      lastSeen,
      checkedAt: formatAmsterdamTime(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: true,
        detail:
          err instanceof Error
            ? err.message
            : "Ошибка подключения к Telegram API.",
      },
      { status: 500 }
    );
  } finally {
    if (client) {
      await client.disconnect().catch(() => {});
    }
  }
}
