import { NextRequest, NextResponse } from "next/server";
import net from "net";
import { isPublicHost } from "../../lib/ssrf";
import { checkIpReputation } from "../../lib/ip-reputation";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  let ip = "";
  try {
    const body = (await request.json()) as { ip?: unknown };
    ip = typeof body.ip === "string" ? body.ip.trim() : "";
  } catch {
    return NextResponse.json({ error: "bad_request", detail: "Некорректный запрос." }, { status: 400 });
  }

  if (!net.isIP(ip)) {
    return NextResponse.json({ error: "invalid_ip", detail: "Введите корректный IPv4 или IPv6 адрес." }, { status: 400 });
  }
  // Внутренние и зарезервированные адреса в публичных базах не бывают: репутации у них нет
  if (!(await isPublicHost(ip))) {
    return NextResponse.json({ error: "not_public", detail: "Это внутренний или зарезервированный адрес. Репутацию можно проверить только у публичных IP." }, { status: 400 });
  }

  const result = await checkIpReputation(ip);
  return NextResponse.json(result);
}
