import { useMemo, useState } from 'react';
import { Download, Share2 } from 'lucide-react';

import {
  SEASONS,
  TONES,
  TONE_MAP,
  isToneId,
  resolveToneId,
  type Swatch,
  type ToneInfo
} from '@/lib/personal-color-tones';
import { DrapeStudio } from './DrapeStudio';
import { PersonalColorShareCard } from './PersonalColorShareCard';
import { ShareLinkButton } from '@/components/share/ShareLinkButton';
import { personalColorText, type PersonalColorLocale } from '@/lib/personal-color-i18n';
import { downloadBlob } from '@/lib/browser-download';

type RawSwatch = { name?: string; hex?: string; use?: string; reason?: string };

export type PersonalColorAnalysis = {
  version?: number;
  summary?: string;
  confidence?: string;
  toneId?: string;
  runnerUpToneId?: string;
  matchPercent?: number;
  season?: string;
  secondaryTone?: string;
  undertone?: string;
  chroma?: string;
  contrast?: string;
  warmthScore?: number;
  brightnessScore?: number;
  saturationScore?: number;
  contrastScore?: number;
  featureColors?: { skin?: string; hair?: string; eye?: string };
  photoCheck?: { score?: number; lighting?: string; issues?: string[] };
  signatureKeywords?: string[];
  bestPalette?: RawSwatch[];
  avoidPalette?: RawSwatch[];
  bestColors?: string[];
  avoidColors?: string[];
  makeup?: { base?: string; lip?: string; lipHex?: string; blush?: string; blushHex?: string; eye?: string; eyeHex?: string };
  hair?: { best?: string; bestHex?: string; avoid?: string };
  stylingTips?: string[];
  cautions?: string[];
};

export type ReportData = ReturnType<typeof toReport>;

const HEX = /^#[0-9A-F]{6}$/i;
const hexOr = (value: string | undefined, fallback: string) => (value && HEX.test(value) ? value.toUpperCase() : fallback);

const defaultSkin: Record<string, string> = { '봄 웜': '#F1CDB0', '여름 쿨': '#EBC8BC', '가을 웜': '#D9AD8C', '겨울 쿨': '#E3BFB0' };

const toSwatches = (raw: RawSwatch[] | undefined, fallback: Swatch[], noteKey: 'use' | 'reason') => {
  const list = (raw ?? [])
    .filter((item) => item?.name && item.hex && HEX.test(item.hex))
    .map((item) => ({ name: item.name as string, hex: (item.hex as string).toUpperCase(), note: item[noteKey] || undefined }));
  return list.length >= 3 ? list : fallback;
};

const clamp = (value: number | undefined, fallback = 50) => (Number.isFinite(value) ? Math.max(0, Math.min(100, Number(value))) : fallback);

// Normalizes both v2 (12-tone, hex) and older v1 results into one render-ready shape.
export const toReport = (analysis: PersonalColorAnalysis) => {
  const tone = TONE_MAP[resolveToneId(analysis.toneId, analysis.season, analysis.secondaryTone)];
  const runnerUp = isToneId(analysis.runnerUpToneId) && analysis.runnerUpToneId !== tone.id ? TONE_MAP[analysis.runnerUpToneId] : null;
  return {
    tone,
    runnerUp,
    matchPercent: analysis.matchPercent ? clamp(analysis.matchPercent) : null,
    summary: analysis.summary || tone.tagline,
    confidence: analysis.confidence,
    undertone: analysis.undertone,
    chroma: analysis.chroma,
    contrast: analysis.contrast,
    hasAxes: [analysis.warmthScore, analysis.brightnessScore, analysis.saturationScore, analysis.contrastScore]
      .every(value => typeof value === 'number' && Number.isFinite(value)),
    axes: {
      warmth: clamp(analysis.warmthScore),
      brightness: clamp(analysis.brightnessScore),
      saturation: clamp(analysis.saturationScore),
      contrast: clamp(analysis.contrastScore)
    },
    features: {
      skin: hexOr(analysis.featureColors?.skin, defaultSkin[tone.season]),
      hair: hexOr(analysis.featureColors?.hair, '#3B2A22'),
      eye: hexOr(analysis.featureColors?.eye, '#3A2A20')
    },
    photoCheck: analysis.photoCheck?.score != null ? analysis.photoCheck : null,
    keywords: analysis.signatureKeywords ?? [],
    best: toSwatches(analysis.bestPalette, tone.best, 'use'),
    avoid: toSwatches(analysis.avoidPalette, tone.avoid, 'reason'),
    lip: { ...tone.lip, hex: hexOr(analysis.makeup?.lipHex, tone.lip.hex), note: analysis.makeup?.lip },
    blush: { ...tone.blush, hex: hexOr(analysis.makeup?.blushHex, tone.blush.hex), note: analysis.makeup?.blush },
    eye: { ...tone.eye, hex: hexOr(analysis.makeup?.eyeHex, tone.eye.hex), note: analysis.makeup?.eye },
    base: analysis.makeup?.base,
    hairBest: { ...tone.hair[0], hex: hexOr(analysis.hair?.bestHex, tone.hair[0].hex), note: analysis.hair?.best },
    hairAvoid: analysis.hair?.avoid,
    tips: analysis.stylingTips ?? [],
    cautions: analysis.cautions ?? []
  };
};

function ToneMap({ current, runnerUp, locale }: { current: ToneInfo; runnerUp: ToneInfo | null; locale?: PersonalColorLocale }) {
  return (
    <div className="grid grid-cols-4 gap-2">
      {SEASONS.map((season) => (
        <div key={season} className="space-y-2">
          <p className="text-center text-xs font-bold text-slate-500">{locale === 'ko' ? season : TONES.find((tone) => tone.season === season)?.english.split(' ')[0]}</p>
          {TONES.filter((item) => item.season === season).map((item) => {
            const isCurrent = item.id === current.id;
            const isRunner = item.id === runnerUp?.id;
            return (
              <div
                key={item.id}
                className={`relative flex h-16 flex-col justify-end rounded-xl p-2 transition sm:h-20 ${isCurrent ? 'ring-4 ring-slate-900 ring-offset-2' : isRunner ? 'outline-2 outline-offset-2 outline-dashed outline-slate-500' : 'opacity-60'}`}
                style={{ backgroundColor: item.best[0]?.hex }}
              >
                {isCurrent || isRunner ? (
                  <span className={`absolute right-1.5 top-1.5 rounded-full px-1.5 py-0.5 text-[9px] font-black ${isCurrent ? 'bg-slate-900 text-white' : 'bg-white/90 text-slate-700'}`}>
                    {isCurrent ? 'MY' : locale === 'ko' ? '2순위' : '2ND'}
                  </span>
                ) : null}
                <span className="rounded-md bg-white/85 px-1.5 py-0.5 text-center text-[11px] font-bold text-slate-800">{locale === 'ko' ? item.sub : item.english.split(' ').slice(1).join(' ')}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const axisDefs = [
  { key: 'warmth', label: '웜감', left: '쿨', right: '웜', gradient: 'linear-gradient(90deg,#7FA7E8,#E9E4DC,#F2A04E)' },
  { key: 'brightness', label: '명도', left: '어두움', right: '밝음', gradient: 'linear-gradient(90deg,#2B2B33,#9C958C,#F7F2EA)' },
  { key: 'saturation', label: '채도', left: '탁함', right: '선명함', gradient: 'linear-gradient(90deg,#A8A29E,#C98B95,#F43F5E)' },
  { key: 'contrast', label: '대비감', left: '부드러움', right: '강함', gradient: 'linear-gradient(90deg,#E7E5E4,#8B8580,#111827)' }
] as const;

function AxisBars({ axes, locale }: { axes: ReportData['axes']; locale?: PersonalColorLocale }) {
  const labels = locale === 'ko' ? axisDefs : [
    { ...axisDefs[0], label: 'Temperature', left: 'Cool', right: 'Warm' },
    { ...axisDefs[1], label: 'Brightness', left: 'Dark', right: 'Light' },
    { ...axisDefs[2], label: 'Saturation', left: 'Muted', right: 'Clear' },
    { ...axisDefs[3], label: 'Contrast', left: 'Soft', right: 'Strong' }
  ];
  return (
    <div className="space-y-4">
      {labels.map((axis) => (
        <div key={axis.key}>
          <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
            <span>{axis.left}</span>
            <span className="text-sm font-bold text-slate-900">{axis.label} {Math.round(axes[axis.key])}</span>
            <span>{axis.right}</span>
          </div>
          <div className="relative mt-1.5 h-3 rounded-full" style={{ background: axis.gradient }}>
            <span
              className="absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-slate-900 shadow-md"
              style={{ left: `${axes[axis.key]}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function Dot({ swatch, label }: { swatch: Swatch; label: string }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 h-11 w-11 shrink-0 rounded-full border-4 border-white shadow-md" style={{ background: swatch.hex }} />
      <div>
        <p className="text-xs font-semibold text-slate-500">{label}</p>
        <p className="text-sm font-bold text-slate-900">
          {swatch.name} <span className="font-mono text-[11px] font-medium text-slate-400">{swatch.hex}</span>
        </p>
        {swatch.note ? <p className="mt-0.5 text-xs leading-5 text-slate-600">{swatch.note}</p> : null}
      </div>
    </div>
  );
}

type Props = { analysis: PersonalColorAnalysis; photoUrl?: string; drapeBestPhotoUrl?: string; comparePhotoUrl?: string; sample?: boolean; locale?: PersonalColorLocale };

export function PersonalColorReport({ analysis, photoUrl, drapeBestPhotoUrl, comparePhotoUrl, sample = false, locale = 'en' }: Props) {
  const t = personalColorText(locale);
  const report = useMemo(() => toReport(analysis), [analysis]);
  const [selectedHex, setSelectedHex] = useState('');
  const [copiedHex, setCopiedHex] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfStatus, setPdfStatus] = useState('');
  const { tone } = report;

  const exportPdf = async (share: boolean) => {
    setPdfBusy(true);
    setPdfStatus('');
    try {
      const { createPersonalColorPdf } = await import('@/lib/personal-color-pdf');
      const file = await createPersonalColorPdf(report, locale, sample);
      if (share && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: locale === 'ko' ? '퍼스널컬러 리포트' : 'Personal color report' });
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
        }
      }
      downloadBlob(file, file.name);
      if (share) setPdfStatus(locale === 'ko' ? '저장한 PDF를 원하는 앱에 첨부해 공유할 수 있어요.' : 'Attach the downloaded PDF in the app you want to share it with.');
    } catch {
      setPdfStatus(locale === 'ko' ? 'PDF를 준비하지 못했어요. 다시 시도해 주세요.' : 'Could not prepare the PDF. Please try again.');
    } finally {
      setPdfBusy(false);
    }
  };

  const copyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(hex);
      window.setTimeout(() => setCopiedHex(''), 1400);
    } catch {
      setCopiedHex('');
    }
  };

  const ko = locale === 'ko';
  const palette = (colors: Swatch[]) => (
    <div className="grid grid-cols-4 gap-x-2 gap-y-4 sm:grid-cols-8">
      {colors.map(item => (
        <div key={item.hex + item.name} className="min-w-0">
          <button type="button" className="block w-full text-left text-xs font-semibold" aria-expanded={selectedHex === item.hex}
            onClick={() => setSelectedHex(selectedHex === item.hex ? '' : item.hex)}>
            <span className="mb-2 block aspect-[4/3] rounded-md border border-black/10" style={{ backgroundColor: item.hex }} />
            {item.name}
          </button>
          {selectedHex === item.hex && <div className="mt-1 space-y-1 text-xs text-stone-600">
            {item.note && <p>{item.note}</p>}
            <button type="button" className="font-mono underline" onClick={() => void copyHex(item.hex)}>{copiedHex === item.hex ? t.copied : item.hex}</button>
          </div>}
        </div>
      ))}
    </div>
  );
  const topics = ko ? ['데일리', '캐주얼', '데이트', '격식 있는 자리'] : ['Everyday', 'Casual', 'Date', 'Formal'];
  const roles = ko ? ['상의', '하의·아우터', '액세서리'] : ['Top', 'Bottoms or outerwear', 'Accessories'];
  const hairColors = [report.hairBest, ...tone.hair].filter((item, index, list) => list.findIndex(other => other.hex === item.hex) === index);
  const prepareHairPreview = (color: Swatch) => {
    const mime = photoUrl?.match(/^data:(image\/(?:jpeg|png|webp));base64,/i)?.[1];
    if (!mime) return;
    const key = 'manytool-ai-image-draft-v1';
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, JSON.stringify({
        mode: 'hairstyle',
        userInputs: { hairstyle: `Change hair color only to ${color.hex}; keep the cut.` },
        imageDataUrl: photoUrl,
        imageName: 'personal-color-portrait',
        imageType: mime,
        imageLastModified: Date.now()
      }));
    } catch {
      // The tool still accepts a manual upload if session storage is unavailable.
    }
  };
  const heading = (label: string) => <h4 className="mb-4 text-xl font-semibold tracking-tight sm:text-2xl">{label}</h4>;

  return (
    <article className="min-w-0 divide-y divide-stone-200 text-stone-900">
      <section className="grid items-center gap-5 pb-8 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] sm:gap-10">
        {photoUrl && <img src={photoUrl} alt={sample ? t.sample : ko ? '분석에 사용한 내 사진' : 'Portrait used for analysis'}
          className="mx-auto aspect-[5/4] max-h-[380px] w-full rounded-lg object-cover object-center sm:aspect-[4/5]" />}
        <div className="min-w-0">
          <p className="mb-2 text-sm font-medium text-rose-800">{sample ? t.sample : ko ? '나의 퍼스널컬러' : 'Your personal color'}</p>
          <h3 className="text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">{ko ? tone.label : tone.english}</h3>
          <p className="mt-3 text-base leading-relaxed text-stone-700">{ko ? tone.tagline : report.summary.split(/(?<=[.!?])\s+/)[0]}</p>
          {report.keywords.length > 0 && <p className="mt-2 text-sm text-stone-600">{report.keywords.slice(0, 3).join(' · ')}</p>}
          <div className="mt-5 flex h-7 overflow-hidden rounded-md" aria-label={t.palette}>
            {report.best.map(item => <span key={item.hex + item.name} className="flex-1" style={{ backgroundColor: item.hex }} />)}
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {report.best.slice(0, 3).map(item => <div key={item.hex + item.name} className="min-w-0">
              <div className="h-12 rounded-md border border-black/10" style={{ backgroundColor: item.hex }} />
              <p className="mt-1 text-xs font-semibold">{item.name}</p>
              {item.note && <p className="mt-1 text-xs text-stone-600">{item.note}</p>}
            </div>)}
          </div>
        </div>
      </section>

      <section className="py-7">
        {heading(ko ? '먼저 입어볼 추천 컬러' : 'Colors to try first')}
        {palette(report.best)}
      </section>

      <DrapeStudio report={report} photoUrl={drapeBestPhotoUrl ?? photoUrl} comparePhotoUrl={comparePhotoUrl} locale={locale} />

      <section className="py-7">
        {heading(t.hairColor)}
        <div className="grid gap-4 sm:grid-cols-3">
          {hairColors.map(item => <div key={item.hex}>
            <Dot swatch={item} label={item === report.hairBest ? t.recommended : t.alternative} />
            {!sample && <a className="ml-14 mt-2 inline-block text-xs font-semibold text-rose-800 underline underline-offset-4"
              href="/ai-image-generator/hairstyle/" onClick={() => prepareHairPreview(item)}>
              {ko ? '이 색으로 헤어 미리보기' : 'Preview this hair color'}
            </a>}
          </div>)}
        </div>
        {report.hairAvoid && <p className="mt-4 text-sm text-stone-600">{t.avoidColor} · {report.hairAvoid}</p>}
        {!sample && <p className="mt-4 text-xs text-stone-600">{ko ? '헤어 도구에서 사진과 색을 확인한 뒤 생성할 수 있어요. 이미지 생성 비용은 헤어 도구에서 확인해 주세요.' : 'Review the photo, shade and separate price in the AI hair tool before generating.'}</p>}
      </section>

      <details className="py-6">
        <summary className="cursor-pointer text-xl font-semibold tracking-tight">{t.makeup}</summary>
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          <Dot swatch={report.lip} label={t.lip} />
          <Dot swatch={report.blush} label={t.blush} />
          <Dot swatch={report.eye} label={t.eyeMakeup} />
        </div>
        {report.base && <p className="mt-4 text-sm text-stone-600">{t.base} · {report.base}</p>}
      </details>

      <section className="py-7">
        {heading(ko ? '옷장에 적용하는 컬러 조합' : 'Color combinations for your wardrobe')}
        <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
          {[[0,3,5], [1,4,0], [2,0,6], [3,5,1]].map((group, index) => <div key={topics[index]}>
            <h5 className="mb-2 text-sm font-semibold">{topics[index]}</h5>
            <div className="grid grid-cols-3 gap-1">
              {group.map((color, slot) => {
                const item = report.best[color % report.best.length];
                return <div key={color} className="min-w-0">
                  <div className="h-11 rounded-sm border border-black/10" style={{ backgroundColor: item.hex }} />
                  <p className="mt-1 text-xs text-stone-500">{roles[slot]}</p>
                  <p className="break-words text-xs font-medium">{item.name}</p>
                </div>;
              })}
            </div>
          </div>)}
        </div>
      </section>

      <section className="py-7">
        {heading(ko ? '얼굴 가까이 쓸 때 주의할 색' : 'Colors to use carefully near your face')}
        <p className="mb-4 text-sm text-stone-600">{ko ? '좋아하는 색이라면 하의나 가방에 활용해 보세요.' : 'Try these on bottoms or a bag if you enjoy wearing them.'}</p>
        {palette(report.avoid)}
      </section>

      {report.tips.length > 0 && <section className="py-7">
        {heading(t.styling)}
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-stone-700">{report.tips.map(item => <li key={item}>{item}</li>)}</ul>
      </section>}

      <details className="py-6">
        <summary className="cursor-pointer text-xl font-semibold tracking-tight">{ko ? '전문가 상세 분석' : 'Detailed analysis'}</summary>
        <p className="my-4 text-sm leading-relaxed text-stone-700">{report.summary}</p>
        {report.runnerUp && <p className="mb-4 text-sm">{t.runnerUp} · {ko ? report.runnerUp.label : report.runnerUp.english}</p>}
        <div className="grid gap-6 lg:grid-cols-2">
          <div><h5 className="mb-3 font-semibold">{t.toneMap}</h5><ToneMap current={tone} runnerUp={report.runnerUp} locale={locale} /></div>
          {report.hasAxes && <div><h5 className="mb-3 font-semibold">{t.diagnosis}</h5><AxisBars axes={report.axes} locale={locale} /></div>}
        </div>
        <div className="my-5 flex flex-wrap gap-4">
          {([[t.skin, report.features.skin], [t.hair, report.features.hair], [t.eye, report.features.eye]] as const).map(([label, hex]) => <div key={label} className="flex items-center gap-2 text-xs">
            <span className="h-5 w-5 rounded-full border border-black/10" style={{ backgroundColor: hex }} />{label} <span className="font-mono">{hex}</span>
          </div>)}
        </div>
        {(report.photoCheck || report.cautions.length > 0) && <div className="space-y-2 text-sm text-stone-700">
          <h5 className="font-semibold text-stone-900">{ko ? '촬영 조건과 분석 한계' : 'Photo conditions and limitations'}</h5>
          <p>{report.photoCheck?.lighting}</p>
          <ul className="list-disc space-y-1 pl-5">{[...(report.photoCheck?.issues ?? []), ...report.cautions].map((item, index) => <li key={index}>{item}</li>)}</ul>
        </div>}
      </details>

      <section className="py-7">
        {heading(ko ? '결과 저장 및 공유' : 'Save and share')}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pdfBusy} onClick={() => void exportPdf(false)}
            className="inline-flex items-center gap-2 rounded-lg bg-stone-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            <Download className="h-4 w-4" />{ko ? 'PDF 다운로드' : 'Download PDF'}
          </button>
          <button type="button" disabled={pdfBusy} onClick={() => void exportPdf(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-stone-300 px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
            <Share2 className="h-4 w-4" />{ko ? 'PDF 공유' : 'Share PDF'}
          </button>
          <button type="button" onClick={() => setShareOpen(value => !value)}
            className="rounded-lg border border-stone-300 px-4 py-2.5 text-sm font-semibold">{t.save}</button>
          <ShareLinkButton url={`/personal-color/result/${tone.id}`} title={ko ? tone.label : tone.english} label={t.share}
            className="inline-flex items-center gap-2 rounded-lg border border-stone-300 px-4 py-2.5 text-sm font-semibold" />
        </div>
        {pdfStatus && <p role="status" className="mt-2 text-sm text-stone-700">{pdfStatus}</p>}
        {shareOpen && <div className="mt-5"><PersonalColorShareCard report={report} photoUrl={photoUrl} onClose={() => setShareOpen(false)} /></div>}
      </section>
    </article>
  );
}

export default PersonalColorReport;
