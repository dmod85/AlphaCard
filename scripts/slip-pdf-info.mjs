import crypto from 'crypto';
import { PDFDocument, PDFName, PDFArray, PDFDict, decodePDFRawStream } from 'pdf-lib';

// Describes a packing slip PDF so the print agent can log exactly what it sent to
// the printer: page size, a /Rotate entry, the embedded slip's box, and the angle
// the slip is placed at. Used to compare the website-made PDF with a locally made one.

function multiply(m, n) {
  // PDF "cm": the new matrix is applied first, then the existing one.
  return [
    n[0] * m[0] + n[1] * m[2], n[0] * m[1] + n[1] * m[3],
    n[2] * m[0] + n[3] * m[2], n[2] * m[1] + n[3] * m[3],
    n[4] * m[0] + n[5] * m[2] + m[4], n[4] * m[1] + n[5] * m[3] + m[5],
  ];
}

function contentText(doc, page) {
  const contents = page.node.get(PDFName.of('Contents'));
  const resolved = contents && doc.context.lookup(contents);
  const streams = resolved instanceof PDFArray ? resolved.asArray().map((r) => doc.context.lookup(r)) : [resolved];
  return streams
    .filter(Boolean)
    .map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'))
    .join('\n');
}

export async function describeSlipPdf(bytes) {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const page = doc.getPage(0);
    const { width, height } = page.getSize();

    let formBox = null;
    const xobjects = page.node.Resources()?.get(PDFName.of('XObject'));
    if (xobjects instanceof PDFDict) {
      for (const [, ref] of xobjects.entries()) {
        const form = doc.context.lookup(ref);
        const box = form?.dict?.get(PDFName.of('BBox'));
        if (box instanceof PDFArray) {
          formBox = box.asArray().map((n) => Number(n.toString()));
          break;
        }
      }
    }

    let matrix = [1, 0, 0, 1, 0, 0];
    for (const m of contentText(doc, page).matchAll(/(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+cm/g)) {
      matrix = multiply(matrix, m.slice(1, 7).map(Number));
    }
    const placementDegrees = Math.round((Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI);

    return {
      pages: doc.getPageCount(),
      width,
      height,
      pageRotate: page.getRotation().angle,
      formBox,
      placementDegrees,
      placementMatrix: matrix.map((n) => n.toFixed(2)).join(' '),
    };
  } catch (err) {
    return { error: err?.message || String(err) };
  }
}

export function formatSlipPdfInfo(orderNumber, source, bytes, info) {
  const sha = crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 8);
  if (info.error) return `[print-agent] slip pdf ${orderNumber} (${source}): unreadable (${info.error}) bytes=${bytes.length} sha1=${sha}`;
  return (
    `[print-agent] slip pdf ${orderNumber} (${source}): ${info.width}x${info.height} pageRotate=${info.pageRotate} ` +
    `placement=${info.placementDegrees}deg form=${(info.formBox ?? []).join(',')}${info.pages > 1 ? ` pages=${info.pages}` : ''} bytes=${bytes.length} sha1=${sha}`
  );
}
