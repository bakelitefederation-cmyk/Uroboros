// app/api/link-check/route.ts — раскрутка короткой ссылки + сверка с URLhaus и PhishTank
import { NextRequest, NextResponse } from "next/server";
import { expandUrl, isKnownShortener, parseHttpUrl } from "../../lib/unshorten";
import { checkUrls, MAX_CHECKED, verdictOf } from "../../lib/blocklists";
import type { LinkCheckResult } from "../../lib/blocklists";

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { url?: unknown };
  const parsed = typeof body.url === "string" ? parseHttpUrl(body.url) : null;
  if (!parsed) {
    return NextResponse.json(
      { error: "invalid_url", detail: "Введите ссылку, например https://bit.ly/abc123 (только http/https, стандартные порты)." },
      { status: 400 },
    );
  }

  const input = parsed.toString();
  const expansion = await expandUrl(input);

  // Если уже первый адрес указывает во внутреннюю сеть — ничего не делаем
  if (expansion.stopped === "blocked" && expansion.chain.length === 1) {
    return NextResponse.json({ error: "blocked", detail: "Адрес не найден или указывает на внутреннюю сеть." }, { status: 400 });
  }

  // Проверяем исходную ссылку, конечную и промежуточные: вредоносной может быть любая из них
  const candidates = [...new Set([input, expansion.finalUrl, ...expansion.chain.filter((h) => !h.blocked).map((h) => h.url)])].slice(0, MAX_CHECKED);
  const checks = await checkUrls(candidates);

  const result: LinkCheckResult = {
    input,
    shortener: isKnownShortener(parsed.hostname),
    expansion,
    checks,
    verdict: verdictOf(checks),
  };
  return NextResponse.json(result);
}