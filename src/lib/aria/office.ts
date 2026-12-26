/* ------------------------------------------------------------------------
   ARIA OFFICE - real documents, made server-side.

   DOCX (docx), XLSX (exceljs), PPTX (pptxgenjs), PDF (pdf-lib) - each
   generator takes simple structured content and writes a real file into
   the user's workspace. No fake files, no placeholders.
------------------------------------------------------------------------- */

import { promises as fs } from 'fs'
import path from 'path'
import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } from 'docx'
import ExcelJS from 'exceljs'
import PptxGenJS from 'pptxgenjs'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { resolveWorkspace, ensureWorkspace } from './files'

export interface DocBlock {
  kind: 'heading' | 'paragraph' | 'bullet' | 'numbered'
  text: string
  level?: number
}

export interface SheetSpec {
  name: string
  headers?: string[]
  rows?: (string | number | null)[][]
}

export interface SlideSpec {
  title: string
  bullets: string[]
  notes?: string
}

/** parse light markdown (headings, bullets, paragraphs) into blocks */
export function parseMarkdownBlocks(md: string): DocBlock[] {
  const blocks: DocBlock[] = []
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    const h = line.match(/^(#{1,4})\s+(.*)$/)
    if (h) {
      blocks.push({ kind: 'heading', text: h[2], level: h[1].length })
      continue
    }
    if (/^[-*•]\s+/.test(line)) {
      blocks.push({ kind: 'bullet', text: line.replace(/^[-*•]\s+/, '') })
      continue
    }
    if (/^\d+[.)]\s+/.test(line)) {
      blocks.push({ kind: 'numbered', text: line.replace(/^\d+[.)]\s+/, '') })
      continue
    }
    blocks.push({ kind: 'paragraph', text: line })
  }
  return blocks
}

function safeName(name: string): string {
  return name.replace(/[^\w\s.-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document'
}

function cleanText(t: string): string {
  return t
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/^#{1,6}\s*/, '')
    .trim()
}

async function writeOut(rel: string, data: Buffer | Uint8Array): Promise<string> {
  await ensureWorkspace()
  const abs = resolveWorkspace(rel)
  if (!abs) throw new Error('Path escapes the workspace')
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, data)
  return rel
}

/* --------------------------------- DOCX ---------------------------------- */

export async function createDocx(title: string, blocks: DocBlock[], rel: string): Promise<string> {
  const headingFor = (level?: number) =>
    level === 1
      ? HeadingLevel.HEADING_1
      : level === 2
        ? HeadingLevel.HEADING_2
        : level === 3
          ? HeadingLevel.HEADING_3
          : HeadingLevel.HEADING_4

  const children: Paragraph[] = [
    new Paragraph({
      text: cleanText(title),
      heading: HeadingLevel.TITLE,
      alignment: AlignmentType.LEFT,
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Made by Aria - ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`,
          color: '8a7568',
          size: 20,
        }),
      ],
    }),
  ]

  for (const b of blocks) {
    const text = cleanText(b.text)
    if (!text) continue
    if (b.kind === 'heading') {
      children.push(new Paragraph({ text, heading: headingFor(b.level) }))
    } else if (b.kind === 'bullet') {
      children.push(new Paragraph({ text, bullet: { level: 0 } }))
    } else if (b.kind === 'numbered') {
      children.push(new Paragraph({ text, numbering: { reference: 'aria-numbering', level: 0 } }))
    } else {
      children.push(
        new Paragraph({
          children: [new TextRun({ text, size: 24 })],
          spacing: { after: 140 },
        }),
      )
    }
  }

  const doc = new Document({
    numbering: {
      config: [
        {
          reference: 'aria-numbering',
          levels: [
            { level: 0, format: 'decimal' as const, text: '%1.', alignment: AlignmentType.LEFT },
          ],
        },
      ],
    },
    sections: [{ children }],
  })
  const buf = await Packer.toBuffer(doc)
  const out = rel || `documents/${safeName(title)}.docx`
  return writeOut(out, buf)
}

/* --------------------------------- XLSX ---------------------------------- */

export async function createXlsx(title: string, sheets: SheetSpec[], rel: string): Promise<string> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Aria'
  const list = sheets.length > 0 ? sheets : [{ name: 'Sheet1', headers: [], rows: [] as (string | number | null)[][] }]
  list.forEach((spec, i) => {
    const ws = wb.addWorksheet(spec.name || `Sheet${i + 1}`)
    if (spec.headers && spec.headers.length > 0) {
      const headerRow = ws.addRow(spec.headers)
      headerRow.font = { bold: true }
      headerRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E9E4' } }
      })
    }
    for (const row of spec.rows ?? []) ws.addRow(row)
    if ((spec.headers?.length ?? 0) > 0) ws.columns.forEach((c) => {
      let max = 10
      c.eachCell?.({ includeEmpty: false }, (cell) => {
        max = Math.max(max, String(cell.value ?? '').length + 2)
      })
      c.width = Math.min(60, max)
    })
    ws.views = [{ state: 'frozen', ySplit: spec.headers?.length ? 1 : 0 }]
  })
  const data = await wb.xlsx.writeBuffer()
  const out = rel || `spreadsheets/${safeName(title)}.xlsx`
  return writeOut(out, new Uint8Array(data))
}

/* --------------------------------- PPTX ---------------------------------- */

export async function createPptx(title: string, slides: SlideSpec[], rel: string): Promise<string> {
  const pptx = new PptxGenJS()
  pptx.title = title
  pptx.author = 'Aria'

  const list = slides.length > 0 ? slides : [{ title, bullets: ['Made by Aria'] }]

  // a quiet title slide
  const cover = pptx.addSlide()
  cover.background = { color: '1c1113' }
  cover.addText(cleanText(title), {
    x: 0.6, y: 2.2, w: 8.8, h: 1.2,
    fontSize: 34, bold: true, color: 'F2E7DE',
  })
  cover.addText(`Aria - ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`, {
    x: 0.6, y: 3.4, w: 8.8, h: 0.5,
    fontSize: 14, color: 'C4A99C',
  })

  for (const s of list) {
    const slide = pptx.addSlide()
    slide.addText(cleanText(s.title), {
      x: 0.6, y: 0.5, w: 8.8, h: 0.9,
      fontSize: 24, bold: true, color: '2A1A16',
    })
    if (s.bullets.length > 0) {
      slide.addText(
        s.bullets.map((b) => ({ text: cleanText(b), options: { bullet: true, breakLine: true } })),
        { x: 0.9, y: 1.6, w: 8.2, h: 4.6, fontSize: 16, color: '3D2B26', lineSpacingMultiple: 1.25 },
      )
    }
    if (s.notes) slide.addNotes(s.notes)
  }

  const data = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer
  const out = rel || `presentations/${safeName(title)}.pptx`
  return writeOut(out, data)
}

/* ---------------------------------- PDF ----------------------------------- */

export async function createPdf(title: string, blocks: DocBlock[], rel: string): Promise<string> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(title)
  pdf.setCreator('Aria')
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)

  const PAGE_W = 595.28
  const PAGE_H = 841.89
  const MARGIN = 56
  const MAX_W = PAGE_W - MARGIN * 2

  let page = pdf.addPage([PAGE_W, PAGE_H])
  let y = PAGE_H - MARGIN

  const text = (s: string, size: number, isBold: boolean, color = rgb(0.16, 0.11, 0.1)) => {
    const f = isBold ? bold : font
    // wrap by measuring each word - honest widths, no clipping
    const words = cleanText(s).split(/\s+/)
    let line = ''
    const lines: string[] = []
    for (const w of words) {
      const candidate = line ? line + ' ' + w : w
      if (f.widthOfTextAtSize(candidate, size) > MAX_W && line) {
        lines.push(line)
        line = w
      } else {
        line = candidate
      }
    }
    if (line) lines.push(line)
    for (const l of lines) {
      if (y < MARGIN + size * 2) {
        page = pdf.addPage([PAGE_W, PAGE_H])
        y = PAGE_H - MARGIN
      }
      page.drawText(l, { x: MARGIN, y, size, font: f, color })
      y -= size * 1.5
    }
  }

  text(title, 24, true, rgb(0.35, 0.12, 0.14))
  y -= 8
  text(`Made by Aria - ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`, 10, false, rgb(0.55, 0.45, 0.42))
  y -= 14

  for (const b of blocks) {
    if (!cleanText(b.text)) continue
    if (b.kind === 'heading') {
      y -= 6
      text(b.text, b.level && b.level <= 2 ? 16 : 14, true)
      y -= 2
    } else if (b.kind === 'bullet' || b.kind === 'numbered') {
      const prefix = b.kind === 'bullet' ? '-  ' : '•  '
      text(prefix + b.text, 11, false)
    } else {
      text(b.text, 11, false)
      y -= 4
    }
  }

  const bytes = await pdf.save()
  const out = rel || `documents/${safeName(title)}.pdf`
  return writeOut(out, bytes)
}

/* ----------------------- research report export path ---------------------- */

/** turn a markdown report into any of the four formats */
export async function exportMarkdown(
  title: string,
  markdown: string,
  format: 'docx' | 'pdf',
  rel?: string,
): Promise<string> {
  const blocks = parseMarkdownBlocks(markdown)
  if (format === 'pdf') return createPdf(title, blocks, rel ?? `reports/${safeName(title)}.pdf`)
  return createDocx(title, blocks, rel ?? `reports/${safeName(title)}.docx`)
}
