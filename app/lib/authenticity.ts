// Оценка подлинности по метаданным. Это набор признаков, а не доказательство:
// метаданные легко удалить или подделать, поэтому «чисто» никогда не значит «подлинно».
export type Level = "bad" | "warn" | "info" | "ok";
export type Signal = { level: Level; text: string };
export type Verdict = "suspicious" | "no_flags" | "inconclusive";
export type Authenticity = { verdict: Verdict; signals: Signal[] };

const EDITORS = /photoshop|gimp|lightroom|snapseed|canva|affinity|pixelmator|paint\.net|picsart|facetune|photopea|fotor|capture one/i;
const AI_TOOLS = /midjourney|dall[-·\s]?e|stable[\s-]?diffusion|firefly|openai|comfyui|automatic1111|leonardo\.ai|imagen|gemini|flux|sora|novelai/i;
const AI_SOURCE = /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia/i;
const PDF_EDITORS = /ilovepdf|smallpdf|sejda|pdfescape|pdf24|pdfcandy|foxit phantom|nitro|pdf-xchange|pdfsam|pdffiller|online2pdf|acrobat pro/i;

function toDate(v: unknown): Date | null {
  if (v === undefined || v === null || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v).replace(/^D:/, ""));
  return isNaN(d.getTime()) ? null : d;
}
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const fmtD = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

function finish(signals: Signal[], hasData: boolean): Authenticity {
  if (!hasData) return { verdict: "inconclusive", signals };
  const worst = signals.some((s) => s.level === "bad") || signals.some((s) => s.level === "warn");
  return { verdict: worst ? "suspicious" : "no_flags", signals };
}

export function assessPhoto(r: {
  camera: Record<string, any>;
  dates: Record<string, any>;
  software: Record<string, any>;
  xmp: Record<string, any>;
  raw: Record<string, any>;
}): Authenticity {
  const s: Signal[] = [];
  const text = JSON.stringify(r.raw ?? {});
  const sw = [r.software.Software, r.software.ProcessingSoftware, r.xmp.CreatorTool, r.xmp.HistorySoftwareAgent]
    .filter(Boolean)
    .map(String)
    .join(" ");

  const hasData = Object.keys(r.camera).length + Object.keys(r.dates).length + Object.keys(r.software).length > 0;

  if (AI_SOURCE.test(text) || AI_TOOLS.test(sw)) {
    s.push({ level: "bad", text: "В метаданных указана генерация или обработка нейросетью." });
  }
  if (EDITORS.test(sw)) {
    s.push({ level: "warn", text: `Файл прошёл через графический редактор: ${sw.trim()}.` });
  } else if (r.xmp.HistorySoftwareAgent) {
    s.push({ level: "warn", text: "В XMP сохранена история правок." });
  }

  const orig = toDate(r.dates.DateTimeOriginal);
  const mod = toDate(r.dates.ModifyDate);
  const now = Date.now();
  for (const [k, v] of Object.entries(r.dates)) {
    const d = toDate(v);
    if (d && d.getTime() > now + DAY) s.push({ level: "bad", text: `Дата «${k}» (${fmtD(d)}) находится в будущем.` });
  }
  if (orig && mod) {
    const diff = mod.getTime() - orig.getTime();
    if (diff < -MIN) s.push({ level: "bad", text: "Дата изменения раньше даты съёмки: так не бывает у нетронутого файла." });
    else if (diff > 2 * MIN) s.push({ level: "warn", text: `Файл сохранялся после съёмки (через ${diff > DAY ? Math.round(diff / DAY) + " дн." : Math.round(diff / MIN) + " мин."}).` });
  }

  if (r.camera.Make || r.camera.Model) {
    const exposure = ["ExposureTime", "FNumber", "ISO"].filter((k) => r.camera[k] === undefined).length;
    if (exposure >= 2) s.push({ level: "warn", text: "Указана модель камеры, но нет параметров экспозиции: поля могли быть дописаны вручную." });
    else s.push({ level: "ok", text: "Данные камеры и экспозиции согласованы между собой." });
  } else if (hasData) {
    s.push({ level: "info", text: "Нет сведений о камере: это скриншот, экспорт из редактора или очищенный файл." });
  }
  if (!orig && hasData) s.push({ level: "info", text: "Нет даты съёмки (DateTimeOriginal), проверить хронологию нельзя." });

  if (!hasData) s.push({ level: "info", text: "Метаданных почти нет, оценивать нечего. Это не значит, что фото подлинное или поддельное." });
  return finish(s, hasData);
}

export function assessDocument(r: {
  type: string;
  core: Record<string, any>;
  app: Record<string, any>;
}): Authenticity {
  const s: Signal[] = [];
  const c = r.core;
  const hasData = Object.keys(c).length + Object.keys(r.app).length > 0;

  const created = toDate(c.created ?? c.CreationDate);
  const modified = toDate(c.modified ?? c.ModDate);
  const now = Date.now();

  if (created && created.getTime() > now + DAY) s.push({ level: "bad", text: `Дата создания (${fmtD(created)}) находится в будущем.` });
  if (modified && modified.getTime() > now + DAY) s.push({ level: "bad", text: `Дата изменения (${fmtD(modified)}) находится в будущем.` });
  if (created && modified) {
    const diff = modified.getTime() - created.getTime();
    if (diff < -MIN) s.push({ level: "bad", text: "Дата изменения раньше даты создания." });
    else if (diff > DAY) s.push({ level: "info", text: `Документ правили через ${Math.round(diff / DAY)} дн. после создания.` });
    else s.push({ level: "ok", text: "Даты создания и изменения согласованы." });
  } else if (hasData) {
    s.push({ level: "info", text: "Нет одной из дат (создание или изменение): хронологию проверить нельзя." });
  }

  const tool = [c.Producer, c.Creator, r.app.Application].filter(Boolean).map(String).join(" ");
  if (PDF_EDITORS.test(tool) || EDITORS.test(tool)) {
    s.push({ level: "warn", text: `Документ создан или пересохранён программой для правки или онлайн-конвертером: ${tool.trim()}.` });
  }
  if (AI_TOOLS.test(tool)) s.push({ level: "warn", text: "В полях программы упомянут ИИ-инструмент." });

  const author = String(c.creator ?? c.Author ?? "").trim();
  const last = String(c.lastModifiedBy ?? "").trim();
  if (author && last && author !== last) s.push({ level: "info", text: `Автор («${author}») и последний редактор («${last}») — разные люди.` });
  if (!author && !last && hasData) s.push({ level: "info", text: "Автор не указан: поле очищено или документ создан анонимно." });

  const rev = Number(c.revision);
  if (rev > 20) s.push({ level: "info", text: `Много ревизий (${rev}): документ активно редактировали.` });

  if (!hasData) s.push({ level: "info", text: "Метаданных нет, оценивать нечего." });
  return finish(s, hasData);
}
