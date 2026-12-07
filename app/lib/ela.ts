// ELA (Error Level Analysis): картинку пересохраняют в JPEG с известным качеством и смотрят,
// насколько изменился каждый пиксель. Участки, которые уже много раз проходили сжатие, меняются слабо,
// а вставленные или перерисованные могут отличаться по яркости от соседей с похожей текстурой.
// Это подсказка, где присмотреться, а не доказательство подделки: ложных срабатываний много.
import type { Signal } from "./authenticity";

export type ElaRegion = { x: number; y: number; w: number; h: number; share: number };
export type ElaStats = {
  width: number;
  height: number;
  mean: number; // средняя ошибка по всему кадру, 0..255
  median: number; // медиана средней ошибки по блокам 16x16
  p95: number; // 95-й процентиль по блокам
  max: number;
  blocks: number;
  hot: ElaRegion | null; // самая большая связная область блоков с повышенной ошибкой
};
export type ElaVerdict = "uneven" | "even" | "unreliable";
export type ElaAssessment = { verdict: ElaVerdict; signals: Signal[] };

const B = 16;

export function computeEla(orig: Uint8ClampedArray, re: Uint8ClampedArray, w: number, h: number, scale: number) {
  const out = new Uint8ClampedArray(orig.length);
  const bw = Math.ceil(w / B);
  const bh = Math.ceil(h / B);
  const sum = new Float64Array(bw * bh);
  const cnt = new Uint32Array(bw * bh);
  let total = 0;
  let max = 0;

  for (let y = 0; y < h; y++) {
    const rowBlock = (y >> 4) * bw;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const dr = Math.abs(orig[i] - re[i]);
      const dg = Math.abs(orig[i + 1] - re[i + 1]);
      const db = Math.abs(orig[i + 2] - re[i + 2]);
      out[i] = dr * scale;
      out[i + 1] = dg * scale;
      out[i + 2] = db * scale;
      out[i + 3] = 255;
      const l = (dr + dg + db) / 3;
      total += l;
      if (l > max) max = l;
      const bi = rowBlock + (x >> 4);
      sum[bi] += l;
      cnt[bi]++;
    }
  }

  const means = new Float64Array(bw * bh);
  for (let i = 0; i < means.length; i++) means[i] = cnt[i] ? sum[i] / cnt[i] : 0;
  const sorted = Array.from(means).sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const median = at(0.5);
  const p95 = at(0.95);

  // Блоки заметно «горячее» типичных; ищем самую большую связную группу таких блоков
  const thr = Math.max(median * 2.5, median + 1.5);
  const hotMap = new Uint8Array(bw * bh);
  for (let i = 0; i < means.length; i++) hotMap[i] = means[i] > thr ? 1 : 0;

  const seen = new Uint8Array(bw * bh);
  let best: { size: number; minX: number; minY: number; maxX: number; maxY: number } | null = null;
  const stack: number[] = [];
  for (let start = 0; start < hotMap.length; start++) {
    if (!hotMap[start] || seen[start]) continue;
    let size = 0;
    let minX = bw, minY = bh, maxX = 0, maxY = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const cur = stack.pop() as number;
      const cx = cur % bw;
      const cy = (cur - cx) / bw;
      size++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      const nb = [cx > 0 ? cur - 1 : -1, cx < bw - 1 ? cur + 1 : -1, cy > 0 ? cur - bw : -1, cy < bh - 1 ? cur + bw : -1];
      for (const n of nb) {
        if (n >= 0 && hotMap[n] && !seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    if (!best || size > best.size) best = { size, minX, minY, maxX, maxY };
  }

  const blocks = bw * bh;
  const hot: ElaRegion | null = best
    ? {
        x: best.minX * B,
        y: best.minY * B,
        w: Math.min(w, (best.maxX + 1) * B) - best.minX * B,
        h: Math.min(h, (best.maxY + 1) * B) - best.minY * B,
        share: best.size / blocks,
      }
    : null;

  const stats: ElaStats = { width: w, height: h, mean: total / (w * h), median, p95, max, blocks, hot };
  return { out, stats };
}

function place(r: ElaRegion, w: number, h: number): string {
  const cx = (r.x + r.w / 2) / w;
  const cy = (r.y + r.h / 2) / h;
  const horiz = cx < 0.33 ? "слева" : cx > 0.66 ? "справа" : "по центру";
  const vert = cy < 0.33 ? "сверху" : cy > 0.66 ? "снизу" : "в середине";
  return `${vert}, ${horiz}`;
}

export function assessEla(s: ElaStats, fileType: string): ElaAssessment {
  const signals: Signal[] = [];
  let reliable = true;

  if (fileType !== "image/jpeg") {
    signals.push({
      level: "warn",
      text: "Файл не JPEG. ELA построена на следах JPEG-сжатия; у PNG, WebP и скриншотов результат почти ничего не значит.",
    });
    reliable = false;
  }
  if (Math.min(s.width, s.height) < 300) {
    signals.push({ level: "info", text: "Изображение маленькое: статистики слишком мало для выводов." });
    reliable = false;
  }
  if (s.mean < 0.5) {
    signals.push({
      level: "info",
      text: "Ошибка почти нулевая: файл уже сильно сжат или много раз пересохранён (например, через мессенджер), и следы правок стёрлись.",
    });
    reliable = false;
  }

  let flagged = false;
  if (reliable && s.hot && s.blocks >= 64 && s.hot.share >= 0.03 && s.p95 >= 3 * Math.max(s.median, 0.3)) {
    flagged = true;
    signals.push({
      level: "warn",
      text: `Есть связная область (${Math.round(s.hot.share * 100)}% кадра, ${place(s.hot, s.width, s.height)}), где ошибка заметно выше, чем в остальной картинке. Проверьте её глазами: резкие границы и контрастные детали светятся и без подделки.`,
    });
  } else if (reliable) {
    signals.push({ level: "ok", text: "Резко выделяющихся областей не найдено: уровень ошибки по кадру распределён без явных «островов»." });
  }

  const verdict: ElaVerdict = !reliable ? "unreliable" : flagged ? "uneven" : "even";
  return { verdict, signals };
}
