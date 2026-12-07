"use client";
import { useRef, useState } from "react";
import ModuleShell from "../components/ModuleShell";
import { assessEla, computeEla, type ElaAssessment, type ElaStats } from "../lib/ela";

const MAX_PIXELS = 40_000_000;
const MAX_BYTES = 30 * 1024 * 1024;

const HEAD = {
  uneven: { cls: "bg-yellow-500/10 border-yellow-500/30", title: "Есть область с другим уровнем ошибки" },
  even: { cls: "bg-green-500/10 border-green-500/30", title: "Явных аномалий не видно" },
  unreliable: { cls: "bg-white/5 border-white/10", title: "Для этого файла ELA малоинформативна" },
} as const;

const DOT = { bad: "bg-red-400", warn: "bg-yellow-400", info: "bg-gray-400", ok: "bg-green-400" } as const;

type Result = { assessment: ElaAssessment; stats: ElaStats; fileType: string };

export default function ElaPage() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [quality, setQuality] = useState(90);
  const [scale, setScale] = useState(20);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"ela" | "original">("ela");
  const [showBox, setShowBox] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const runId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const elaData = useRef<ImageData | null>(null);

  function paint(box: boolean, stats: ElaStats | null) {
    const canvas = canvasRef.current;
    const img = elaData.current;
    if (!canvas || !img) return;
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(img, 0, 0);
    if (box && stats?.hot) {
      ctx.strokeStyle = "#D4B16A";
      ctx.lineWidth = Math.max(3, Math.round(Math.max(img.width, img.height) / 300));
      ctx.strokeRect(stats.hot.x, stats.hot.y, stats.hot.w, stats.hot.h);
    }
  }

  async function run(f: File, q: number, s: number) {
    const id = ++runId.current;
    setLoading(true);
    setError(null);
    try {
      const bmp = await createImageBitmap(f);
      const w = bmp.width;
      const h = bmp.height;
      if (w * h > MAX_PIXELS) {
        bmp.close();
        if (id === runId.current) setError("Изображение слишком большое для проверки в браузере (больше 40 мегапикселей).");
        return;
      }
      const c1 = document.createElement("canvas");
      c1.width = w;
      c1.height = h;
      const x1 = c1.getContext("2d", { willReadFrequently: true });
      if (!x1) throw new Error("no 2d context");
      x1.fillStyle = "#fff"; // прозрачные места PNG иначе станут чёрными после JPEG
      x1.fillRect(0, 0, w, h);
      x1.drawImage(bmp, 0, 0);
      bmp.close();
      const orig = x1.getImageData(0, 0, w, h);

      const blob = await new Promise<Blob | null>((res) => c1.toBlob(res, "image/jpeg", q / 100));
      if (!blob) throw new Error("jpeg encode failed");
      const bmp2 = await createImageBitmap(blob);
      const c2 = document.createElement("canvas");
      c2.width = w;
      c2.height = h;
      const x2 = c2.getContext("2d", { willReadFrequently: true });
      if (!x2) throw new Error("no 2d context");
      x2.drawImage(bmp2, 0, 0);
      bmp2.close();
      const re = x2.getImageData(0, 0, w, h);

      const { out, stats } = computeEla(orig.data, re.data, w, h, s);
      if (id !== runId.current) return; // пользователь уже выбрал другой файл или параметры
      elaData.current = new ImageData(out, w, h);
      const assessment = assessEla(stats, f.type);
      setResult({ assessment, stats, fileType: f.type });
      paint(showBox, stats);
    } catch {
      if (id === runId.current) setError("Не удалось обработать изображение. Попробуйте JPEG или PNG.");
    } finally {
      if (id === runId.current) setLoading(false);
    }
  }

  function pick(f: File | undefined | null) {
    if (!f) return;
    if (!f.type.startsWith("image/")) {
      setError("Выберите файл изображения.");
      return;
    }
    if (f.size > MAX_BYTES) {
      setError("Файл больше 30 МБ.");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setResult(null);
    setView("ela");
    elaData.current = null;
    void run(f, quality, scale);
  }

  function schedule(q: number, s: number) {
    if (!file) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void run(file, q, s), 350);
  }

  function download() {
    canvasRef.current?.toBlob((b) => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = (file?.name.replace(/\.[^.]+$/, "") || "image") + "-ela.png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, "image/png");
  }

  const head = result ? HEAD[result.assessment.verdict] : null;

  return (
    <ModuleShell
      title="Проверка фото на редактирование (ELA)"
      subtitle="Показывает, как по-разному фото реагирует на повторное JPEG-сжатие. Работает в вашем браузере: файл никуда не отправляется."
      width="2xl"
    >
      <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          pick(e.dataTransfer.files?.[0]);
        }}
        className={
          "cursor-pointer rounded-lg border-2 border-dashed px-4 py-8 text-center text-sm transition " +
          (dragActive ? "border-white/60 bg-white/5" : "border-white/20 hover:border-white/40")
        }
      >
        {file ? (
          <span className="break-all">{file.name}</span>
        ) : (
          <span className="text-gray-400">Перетащите фото сюда или нажмите, чтобы выбрать</span>
        )}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="text-xs text-gray-400">
          Качество пересохранения: <span className="text-white">{quality}</span>
          <input
            type="range"
            min={70}
            max={98}
            value={quality}
            onChange={(e) => {
              const v = Number(e.target.value);
              setQuality(v);
              schedule(v, scale);
            }}
            className="mt-1 w-full accent-[#D4B16A]"
          />
        </label>
        <label className="text-xs text-gray-400">
          Усиление контраста: <span className="text-white">×{scale}</span>
          <input
            type="range"
            min={5}
            max={60}
            value={scale}
            onChange={(e) => {
              const v = Number(e.target.value);
              setScale(v);
              schedule(quality, v);
            }}
            className="mt-1 w-full accent-[#D4B16A]"
          />
        </label>
      </div>

      {error && (
        <div className="mt-6 rounded-lg px-4 py-3 bg-red-500/10 border border-red-500/30">
          <p className="font-bold text-sm">{error}</p>
        </div>
      )}
      {loading && <p className="mt-6 text-sm text-gray-400">Считаю…</p>}

      <div className={result && file ? "mt-6" : "hidden"}>
        <div className="flex flex-wrap items-center gap-2">
          {(["ela", "original"] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={
                "rounded-full border px-4 py-1.5 text-xs transition " +
                (view === v ? "border-[#D4B16A] text-[#D4B16A]" : "border-white/15 text-gray-300 hover:border-white/40")
              }
            >
              {v === "ela" ? "ELA" : "Оригинал"}
            </button>
          ))}
          {result?.stats.hot && result.assessment.verdict === "uneven" && (
            <label className="ml-auto flex items-center gap-2 text-xs text-gray-300">
              <input
                type="checkbox"
                checked={showBox}
                onChange={(e) => {
                  setShowBox(e.target.checked);
                  paint(e.target.checked, result?.stats ?? null);
                }}
                className="accent-[#D4B16A]"
              />
              Обвести область
            </label>
          )}
        </div>

        <div className="mt-3 overflow-hidden rounded-lg border border-white/10 bg-black/40">
          <canvas ref={canvasRef} className={(view === "ela" ? "block" : "hidden") + " h-auto w-full"} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {preview && view === "original" && <img src={preview} alt="Оригинал" className="h-auto w-full" />}
        </div>

        <button onClick={download} className="mt-3 text-xs underline underline-offset-2 text-gray-300 hover:text-[#D4B16A]">
          Скачать ELA-картинку (PNG)
        </button>

        {head && result && (
          <div className={`mt-4 rounded-lg border px-4 py-3 ${head.cls}`}>
            <p className="text-sm font-bold">{head.title}</p>
            <ul className="mt-2 space-y-1.5">
              {result.assessment.signals.map((s, i) => (
                <li key={i} className="flex gap-2 text-xs text-gray-200">
                  <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[s.level]}`} aria-hidden="true" />
                  <span>{s.text}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[11px] text-gray-400">
              Размер {result.stats.width}×{result.stats.height}, средняя ошибка {result.stats.mean.toFixed(2)}, по блокам: медиана {result.stats.median.toFixed(2)}, 95% {result.stats.p95.toFixed(2)}.
            </p>
          </div>
        )}

        <details className="mt-4 rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-xs leading-relaxed text-gray-300">
          <summary className="cursor-pointer text-sm font-semibold">Как читать картинку</summary>
          <p className="mt-2">
            Сравнивайте участки с похожей текстурой и цветом: небо с небом, кожу с кожей. Если один кусок заметно ярче или темнее соседей, у него другая история сжатия:
            его могли вставить, перерисовать или сильно обработать.
          </p>
          <p className="mt-2">
            Резкие границы, текст, волосы и яркие блики светятся на любой честной фотографии. Однородное свечение по всему кадру обычно значит, что файл целиком сохранён заново.
            Фото из мессенджеров и соцсетей пережато, и ELA там почти бесполезна. Метод не определяет картинки нейросетей и аккуратный монтаж. Используйте его вместе с{" "}
            <a href="/exif" className="underline underline-offset-2 hover:text-[#D4B16A]">
              EXIF
            </a>{" "}
            и обратным поиском.
          </p>
        </details>
      </div>
    </ModuleShell>
  );
}
