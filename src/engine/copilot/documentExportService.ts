import crypto from 'node:crypto';
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import PDFDocument from 'pdfkit';
import PptxGenJSModule from 'pptxgenjs';

export type ExportFileFormat = 'csv' | 'docx' | 'pdf' | 'pptx';

export interface DocumentSectionInput {
  heading: string;
  body: string;
}

export interface ExportDocumentInput {
  format: string;
  title: string;
  subtitle?: string;
  filenameBase?: string;
  headers?: string[];
  rows?: Array<Array<string | number | boolean | null>>;
  sections?: DocumentSectionInput[];
}

export interface GeneratedExportRecord {
  exportId: string;
  filename: string;
  format: ExportFileFormat;
  mimeType: string;
  sizeBytes: number;
  rowCount: number;
  downloadPath: string;
  createdAtIso: string;
  expiresAtMs: number;
  buffer: Buffer;
}

export type GeneratedExportMetadata = Omit<GeneratedExportRecord, 'buffer' | 'expiresAtMs'>;

const EXPORT_TTL_MS = 2 * 60 * 60 * 1000; // 2 horas
const exportsStore = new Map<string, GeneratedExportRecord>();

function pruneExpiredExports() {
  const now = Date.now();
  for (const [id, rec] of exportsStore.entries()) {
    if (rec.expiresAtMs < now) {
      exportsStore.delete(id);
    }
  }
}

export function getExportedDocument(exportId: string): GeneratedExportRecord | null {
  pruneExpiredExports();
  return exportsStore.get(exportId) || null;
}

export function normalizeExportFormat(rawFormat: string): ExportFileFormat {
  const normalized = String(rawFormat || 'csv').trim().toLowerCase().replace(/^\./, '');
  if (['csv', 'excel', 'xlsx', 'xls', 'sheet', 'sheets', 'google_sheet'].includes(normalized)) {
    return 'csv';
  }
  if (['doc', 'docx', 'word', 'google_doc'].includes(normalized)) {
    return 'docx';
  }
  if (normalized === 'pdf') {
    return 'pdf';
  }
  if (['ppt', 'pptx', 'powerpoint', 'slides', 'google_slides'].includes(normalized)) {
    return 'pptx';
  }
  throw new Error(
    `Formato no soportado: "${rawFormat}". Usa uno de: csv, docx, pdf o pptx.`
  );
}

function sanitizeFilenameBase(raw: string): string {
  const cleaned = String(raw || 'reporte_mas3')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'reporte_mas3';
}

function getMimeType(format: ExportFileFormat): string {
  switch (format) {
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'pdf':
      return 'application/pdf';
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  }
}

function escapeCsvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsvBuffer(
  headers: string[],
  rows: Array<Array<string | number | boolean | null>>,
  sections: DocumentSectionInput[]
): Buffer {
  const lines: string[] = [];
  if (headers.length > 0) {
    lines.push(headers.map(escapeCsvCell).join(','));
    for (const row of rows) {
      lines.push(row.map(escapeCsvCell).join(','));
    }
  } else if (sections.length > 0) {
    lines.push('Sección,Contenido');
    for (const sec of sections) {
      lines.push(`${escapeCsvCell(sec.heading)},${escapeCsvCell(sec.body)}`);
    }
  } else {
    lines.push('Mensaje');
    lines.push('Sin datos');
  }
  // BOM UTF-8 para que Excel y Google Sheets reconozcan tildes y ñ automáticamente
  return Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
}

async function buildDocxBuffer(input: {
  title: string;
  subtitle?: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
  sections: DocumentSectionInput[];
}): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      text: input.title,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 120 },
    }),
  ];

  if (input.subtitle) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: input.subtitle,
            color: '475569',
            size: 22,
          }),
        ],
        spacing: { after: 200 },
      })
    );
  }

  for (const sec of input.sections) {
    children.push(
      new Paragraph({
        text: sec.heading,
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 180, after: 80 },
      })
    );
    for (const line of String(sec.body || '').split('\n')) {
      children.push(
        new Paragraph({
          text: line,
          spacing: { after: 80 },
        })
      );
    }
  }

  if (input.headers.length > 0) {
    const headerRow = new TableRow({
      tableHeader: true,
      children: input.headers.map(
        (h) =>
          new TableCell({
            shading: { fill: '0F172A' },
            children: [
              new Paragraph({
                children: [new TextRun({ text: String(h), bold: true, color: 'FFFFFF', size: 18 })],
              }),
            ],
          })
      ),
    });

    const dataRows = input.rows.slice(0, 500).map(
      (row) =>
        new TableRow({
          children: input.headers.map((_, idx) => {
            const cellVal = row[idx] ?? '';
            return new TableCell({
              children: [
                new Paragraph({
                  children: [new TextRun({ text: String(cellVal), size: 18 })],
                }),
              ],
            });
          }),
        })
    );

    children.push(
      new Paragraph({
        text: `Detalle de registros (${input.rows.length})`,
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 220, after: 100 },
      }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [headerRow, ...dataRows],
      })
    );
  }

  const doc = new Document({
    creator: 'MAS.3 Admin Copilot',
    title: input.title,
    sections: [{ children }],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

async function buildPdfBuffer(input: {
  title: string;
  subtitle?: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
  sections: DocumentSectionInput[];
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).fillColor('#0F172A').text(input.title);
    if (input.subtitle) {
      doc.moveDown(0.3).fontSize(10).fillColor('#475569').text(input.subtitle);
    }
    doc.moveDown(0.8);

    for (const sec of input.sections) {
      doc.fontSize(12).fillColor('#E52B39').text(sec.heading);
      doc.moveDown(0.2).fontSize(10).fillColor('#1E293B').text(sec.body || '-');
      doc.moveDown(0.6);
    }

    if (input.headers.length > 0) {
      doc.fontSize(12).fillColor('#0F172A').text(`Registros (${input.rows.length})`);
      doc.moveDown(0.4);

      const previewRows = input.rows.slice(0, 400);
      previewRows.forEach((row, idx) => {
        const pairs = input.headers
          .map((h, i) => `${h}: ${row[i] ?? '-'}`)
          .join(' | ');
        doc.fontSize(8.5).fillColor('#334155').text(`${idx + 1}. ${pairs}`);
        doc.moveDown(0.25);
      });

      if (input.rows.length > 400) {
        doc
          .moveDown(0.4)
          .fontSize(9)
          .fillColor('#64748B')
          .text(`... y ${input.rows.length - 400} registros adicionales (descarga CSV para ver la tabla completa).`);
      }
    }

    doc.end();
  });
}

async function buildPptxBuffer(input: {
  title: string;
  subtitle?: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
  sections: DocumentSectionInput[];
}): Promise<Buffer> {
  const PptxCtor = (PptxGenJSModule as any).default || PptxGenJSModule;
  const pptx = new PptxCtor();
  pptx.layout = 'LAYOUT_16x9';
  pptx.author = 'MAS.3 Admin Copilot';
  pptx.title = input.title;

  // Slide 1: Portada
  const cover = pptx.addSlide();
  cover.background = { color: '0F172A' };
  cover.addText('MAS.3', {
    x: 0.7,
    y: 0.7,
    w: 3,
    h: 0.5,
    fontSize: 20,
    bold: true,
    color: 'E52B39',
  });
  cover.addText(input.title, {
    x: 0.7,
    y: 2.0,
    w: 8.6,
    h: 1.4,
    fontSize: 30,
    bold: true,
    color: 'FFFFFF',
  });
  if (input.subtitle) {
    cover.addText(input.subtitle, {
      x: 0.7,
      y: 3.5,
      w: 8.6,
      h: 0.9,
      fontSize: 14,
      color: 'CBD5E1',
    });
  }

  // Slides de secciones de resumen
  if (input.sections.length > 0) {
    for (let i = 0; i < input.sections.length; i += 2) {
      const slide = pptx.addSlide();
      slide.addText(input.title, {
        x: 0.5,
        y: 0.3,
        w: 9,
        h: 0.4,
        fontSize: 14,
        bold: true,
        color: 'E52B39',
      });

      const pair = input.sections.slice(i, i + 2);
      pair.forEach((sec, idx) => {
        const yOffset = 1.0 + idx * 2.2;
        slide.addText(sec.heading, {
          x: 0.5,
          y: yOffset,
          w: 9,
          h: 0.4,
          fontSize: 16,
          bold: true,
          color: '0F172A',
        });
        slide.addText(sec.body || '-', {
          x: 0.5,
          y: yOffset + 0.45,
          w: 9,
          h: 1.5,
          fontSize: 11,
          color: '334155',
          valign: 'top',
        });
      });
    }
  }

  // Slides de tabla paginadas (máx 10 filas por slide)
  if (input.headers.length > 0 && input.rows.length > 0) {
    const pageSize = 10;
    const maxSlidesRows = input.rows.slice(0, 100); // hasta 10 slides de detalle
    const visibleHeaders = input.headers.slice(0, 6);

    for (let i = 0; i < maxSlidesRows.length; i += pageSize) {
      const slide = pptx.addSlide();
      const pageRows = maxSlidesRows.slice(i, i + pageSize);
      slide.addText(`${input.title} (Registros ${i + 1}-${i + pageRows.length})`, {
        x: 0.4,
        y: 0.25,
        w: 9.2,
        h: 0.4,
        fontSize: 14,
        bold: true,
        color: '0F172A',
      });

      const tableRows = [
        visibleHeaders.map((h) => ({
          text: String(h),
          options: { bold: true, color: 'FFFFFF', fill: { color: '0F172A' }, fontSize: 9 },
        })),
        ...pageRows.map((r) =>
          visibleHeaders.map((_, colIdx) => ({
            text: String(r[colIdx] ?? ''),
            options: { fontSize: 8.5, color: '1E293B' },
          }))
        ),
      ];

      slide.addTable(tableRows, {
        x: 0.4,
        y: 0.8,
        w: 9.2,
        border: { type: 'solid', color: 'CBD5E1', pt: 0.5 },
        autoPage: false,
      });
    }
  }

  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as Uint8Array);
}

export async function generateExportableDocument(
  input: ExportDocumentInput
): Promise<GeneratedExportMetadata> {
  pruneExpiredExports();

  const format = normalizeExportFormat(input.format);
  const headers = Array.isArray(input.headers) ? input.headers.map(String) : [];
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const sections = Array.isArray(input.sections) ? input.sections : [];

  let buffer: Buffer;
  if (format === 'csv') {
    buffer = buildCsvBuffer(headers, rows, sections);
  } else if (format === 'docx') {
    buffer = await buildDocxBuffer({
      title: input.title,
      subtitle: input.subtitle,
      headers,
      rows,
      sections,
    });
  } else if (format === 'pdf') {
    buffer = await buildPdfBuffer({
      title: input.title,
      subtitle: input.subtitle,
      headers,
      rows,
      sections,
    });
  } else {
    buffer = await buildPptxBuffer({
      title: input.title,
      subtitle: input.subtitle,
      headers,
      rows,
      sections,
    });
  }

  const exportId = crypto.randomUUID();
  const baseName = sanitizeFilenameBase(input.filenameBase || input.title);
  const filename = `${baseName}.${format}`;
  const now = Date.now();

  const record: GeneratedExportRecord = {
    exportId,
    filename,
    format,
    mimeType: getMimeType(format),
    sizeBytes: buffer.byteLength,
    rowCount: rows.length,
    downloadPath: `/api/admin/copilot/exports/${exportId}`,
    createdAtIso: new Date(now).toISOString(),
    expiresAtMs: now + EXPORT_TTL_MS,
    buffer,
  };

  exportsStore.set(exportId, record);

  return {
    exportId: record.exportId,
    filename: record.filename,
    format: record.format,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    rowCount: record.rowCount,
    downloadPath: record.downloadPath,
    createdAtIso: record.createdAtIso,
  };
}
