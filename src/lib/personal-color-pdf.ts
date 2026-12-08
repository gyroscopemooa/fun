import type { ReportData } from '@/components/personal-color/PersonalColorReport';
import { personalColorText, type PersonalColorLocale } from './personal-color-i18n';

export async function createPersonalColorPdf(report: ReportData, locale: PersonalColorLocale, sample: boolean) {
  const { jsPDF } = await import('jspdf');
  await document.fonts.ready;
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  const width = Math.floor(pdf.internal.pageSize.getWidth());
  const height = Math.floor(pdf.internal.pageSize.getHeight());
  const margin = 42;
  const canvas = document.createElement('canvas');
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PDF canvas unavailable');
  const ctx = context;
  ctx.scale(2, 2);
  ctx.textBaseline = 'top';
  const t = personalColorText(locale);
  const korean = locale === 'ko';
  const toneName = korean ? report.tone.label : report.tone.english;
  const title = sample ? t.sample : korean ? '퍼스널컬러 리포트' : 'Personal color report';
  const ink = '#172033';
  const accent = '#6B3853';
  let y = 0;

  function resetPage() {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = report.best[0]?.hex ?? accent;
    ctx.fillRect(0, 0, width, 8);
    y = margin;
  }

  function appendPage() {
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText(`ManyTool  /  ${pdf.getNumberOfPages()}`, margin, height - 31);
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, width, height);
  }

  function reserve(space: number) {
    if (y + space <= height - margin) return;
    appendPage();
    pdf.addPage();
    resetPage();
  }

  function write(text: string, { size = 12, bold = false, color = ink, inset = 0 } = {}) {
    if (!text.trim()) return;
    const lines: string[] = [];
    const font = `${bold ? 700 : 400} ${size}px system-ui, "Noto Sans KR", sans-serif`;
    const lineHeight = size + 5;
    ctx.font = font;
    let line = '';
    for (const character of text) {
      if (character === '\n' || (line && ctx.measureText(line + character).width > width - margin * 2 - inset)) {
        lines.push(line.trimEnd());
        line = character === '\n' ? '' : character.trimStart();
      } else {
        line += character;
      }
    }
    if (line) lines.push(line);
    for (const content of lines) {
      reserve(lineHeight);
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.fillText(content, margin + inset, y);
      y += lineHeight;
    }
    y += 2;
  }

  function heading(label: string) {
    reserve(60);
    y += 12;
    write(label, { size: 15, bold: true, color: accent });
  }

  function swatch(item: ReportData['best'][number], label = item.name) {
    reserve(47);
    ctx.fillStyle = item.hex;
    ctx.fillRect(margin, y + 1, 16, 16);
    ctx.strokeStyle = '#64748B';
    ctx.strokeRect(margin, y + 1, 16, 16);
    write(`${label} · ${item.hex}`, { bold: true, inset: 25 });
    if (item.note) write(item.note, { inset: 25 });
  }

  resetPage();
  pdf.setProperties({ title });
  write(title, { size: 14, bold: true, color: accent });
  write(toneName, { size: 30, bold: true });
  if (korean) write(report.tone.tagline, { size: 14 });
  if (report.runnerUp) write(`${t.runnerUp} · ${korean ? report.runnerUp.label : report.runnerUp.english}`);
  write(report.summary);
  if (report.keywords.length) write(report.keywords.join(' · '), { color: accent });

  heading(t.palette);
  report.best.forEach(item => swatch(item));
  heading(t.avoid);
  report.avoid.forEach(item => swatch(item));

  if (report.hasAxes || report.photoCheck) heading(t.diagnosis);
  if (report.hasAxes) {
    const axes = korean ? ['웜·쿨', '명도', '채도', '대비'] : ['Warmth', 'Brightness', 'Saturation', 'Contrast'];
    write(Object.values(report.axes).map((score, index) => `${axes[index]} ${Math.round(score)}`).join(' · '));
  }
  if (report.photoCheck) {
    write(korean ? '촬영 조건과 분석 한계' : 'Photo conditions and limitations', { bold: true });
    if (report.photoCheck.lighting) write(report.photoCheck.lighting);
    report.photoCheck.issues?.forEach(issue => write(issue));
  }

  heading(t.makeup);
  swatch(report.lip, t.lip);
  swatch(report.blush, t.blush);
  swatch(report.eye, t.eyeMakeup);
  if (report.base) write(`${t.base} · ${report.base}`);
  heading(t.hairColor);
  swatch(report.hairBest, t.recommended);
  swatch(report.tone.hair[1], t.alternative);
  if (report.hairAvoid) write(`${t.avoidColor} · ${report.hairAvoid}`);
  if (report.tips.length) {
    heading(t.styling);
    report.tips.forEach(item => write(item));
  }
  if (report.cautions.length) {
    heading(t.cautions);
    report.cautions.forEach(item => write(item));
  }
  appendPage();
  return new File([pdf.output('blob')], 'manytool-personal-color.pdf', { type: 'application/pdf' });
}
