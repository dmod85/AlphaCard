import 'server-only';
import { repeatBuyerLabel } from '@/app/lib/repeat-buyer';
import fs from 'fs';
import path from 'path';
import {
  PDFDocument,
  PDFPage,
  PDFFont,
  PDFImage,
  PDFName,
  StandardFonts,
  rgb,
  degrees,
} from 'pdf-lib';

// Portrait 5x8.5 paper. We set the canvas to exactly 5x8.5 and 
// define a slip width slightly smaller to provide healthy margins.
// We draw the slip on a 5x8.5 canvas, and then embed and rotate it onto
// an 8.5x11 page so the printer can feed it sideways without warnings.
const SLIP_W = 5 * 72; // 360pt
const SLIP_H = 8.5 * 72; // 612pt
// Margin kept clear on the letter page so nothing lands in the printer's dead zone.
export const SLIP_SAFE_INSET = 0.3 * 72; // 21.6pt

// Drop a logo at one of these paths (relative to the repo's public/ dir) to
// have it appear centered in the header. Falls back to store-name text only
// when none is found.
const LOGO_CANDIDATES = ['logo.png', 'logo.jpg', 'logo.jpeg'];

export interface PackingSlipItem {
  title: string;
  sku: string | null;
  ebayItemId: string | null;
  quantity: number;
  soldFor: number;
  pictureUrl: string | null;
}

export interface PackingSlipOrder {
  orderNumber: string;
  salesRecordNumber: string | null;
  saleDate: string | null;
  buyer?: string | null;
  shipTo: {
    name: string | null;
    street1: string | null;
    street2: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    country: string | null;
  };
  shippingService: string | null;
  subtotal: number | null;
  shippingCost: number | null;
  tax: number | null;
  total: number | null;
  items: PackingSlipItem[];
  storeName: string;
  storeUrl?: string | null;
  /**
   * Total orders this buyer has placed with the store, including this one.
   * 2 or more prints the repeat-buyer badge and thank-you line; unset or 1
   * leaves the slip unchanged.
   */
  repeatBuyerOrders?: number | null;
}

function fmt$(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `$${n.toFixed(2)}`;
}

function centerX(font: PDFFont, text: string, size: number, centerAt: number): number {
  return centerAt - font.widthOfTextAtSize(text, size) / 2;
}

function rightX(font: PDFFont, text: string, size: number, rightEdge: number): number {
  return rightEdge - font.widthOfTextAtSize(text, size);
}

async function embedLogo(pdfDoc: PDFDocument): Promise<PDFImage | null> {
  for (const name of LOGO_CANDIDATES) {
    const filePath = path.join(process.cwd(), 'public', name);
    try {
      const bytes = fs.readFileSync(filePath);
      return name.endsWith('.png') ? await pdfDoc.embedPng(bytes) : await pdfDoc.embedJpg(bytes);
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function embedItemImage(pdfDoc: PDFDocument, url: string | null) {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('png') || url.toLowerCase().endsWith('.png')) {
      return await pdfDoc.embedPng(bytes);
    }
    return await pdfDoc.embedJpg(bytes);
  } catch {
    return null;
  }
}

async function embedQrCode(pdfDoc: PDFDocument, data: string) {
  try {
    const QRCode = (await import('qrcode')).default;
    const pngBuffer = await QRCode.toBuffer(data, { margin: 0, width: 200 });
    return await pdfDoc.embedPng(pngBuffer);
  } catch {
    return null;
  }
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (current && font.widthOfTextAtSize(test, size) > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Draws one order upright, 5.25" wide, on the left of a portrait letter page. */
async function drawSlip(
  page: PDFPage,
  pdfDoc: PDFDocument,
  order: PackingSlipOrder,
  font: PDFFont,
  fontBold: PDFFont
) {
  const gray = rgb(0.45, 0.45, 0.45);
  const black = rgb(0.1, 0.1, 0.1);
  const lightGray = rgb(0.82, 0.82, 0.82);
  const boxFill = rgb(0.95, 0.96, 0.97);
  const accent = rgb(0.13, 0.29, 0.72);

  const M = 4;
  const TOP = 4;
  const pageW = SLIP_W;
  const centerLineX = pageW / 2;
  let y = SLIP_H - TOP;

  // ---- Header: logo + store name centered, QR top-right --------------------
  const qrImage = order.storeUrl ? await embedQrCode(pdfDoc, order.storeUrl) : null;
  const qrSize = 40;
  const headerTop = y;

  const logoImage = await embedLogo(pdfDoc);
  const logoSize = 36;
  if (logoImage) {
    const scaled = logoImage.scaleToFit(logoSize, logoSize);
    page.drawImage(logoImage, {
      x: centerLineX - scaled.width / 2,
      y: headerTop - scaled.height,
      width: scaled.width,
      height: scaled.height,
    });
  }
  const storeNameSize = logoImage ? 10 : 13;
  const storeNameY = logoImage ? headerTop - logoSize - 14 : headerTop - 16;
  page.drawText(order.storeName, {
    x: centerX(fontBold, order.storeName, storeNameSize, centerLineX),
    y: storeNameY,
    size: storeNameSize,
    font: fontBold,
    color: black,
  });

  if (qrImage) {
    page.drawImage(qrImage, { x: pageW - M - qrSize, y: headerTop - qrSize, width: qrSize, height: qrSize });
    const caption = 'Visit Our Store';
    page.drawText(caption, {
      x: rightX(font, caption, 8, pageW - M),
      y: headerTop - qrSize - 12,
      size: 8,
      font,
      color: gray,
    });
  }

  // Repeat-buyer badge: bold black bordered box in the empty top-left of the
  // header (no extra height), so it is easy to spot when packing and still
  // prints clearly in black and white.
  const repeatCount = order.repeatBuyerOrders ?? 0;
  const isRepeat = repeatCount >= 2;
  if (isRepeat) {
    const label = repeatBuyerLabel(repeatCount);
    const nameLeft = centerX(fontBold, order.storeName, storeNameSize, centerLineX);
    const logoLeft = logoImage ? centerLineX - logoSize / 2 : Infinity;
    const badgeRoom = Math.min(nameLeft, logoLeft) - 6 - M;
    const badgeW = Math.max(60, Math.min(112, badgeRoom));
    const fit = Math.min(1, (badgeW - 10) / fontBold.widthOfTextAtSize(label.badge, 11));
    const topSize = 11 * fit;
    const subSize = 13 * Math.min(1, (badgeW - 10) / fontBold.widthOfTextAtSize(label.detail, 13));
    const badgeH = 36;
    page.drawRectangle({
      x: M,
      y: headerTop - badgeH,
      width: badgeW,
      height: badgeH,
      borderColor: rgb(0, 0, 0),
      borderWidth: 2.5,
    });
    page.drawText(label.badge, {
      x: M + badgeW / 2 - fontBold.widthOfTextAtSize(label.badge, topSize) / 2,
      y: headerTop - 15,
      size: topSize,
      font: fontBold,
      color: rgb(0, 0, 0),
    });
    page.drawText(label.detail, {
      x: M + badgeW / 2 - fontBold.widthOfTextAtSize(label.detail, subSize) / 2,
      y: headerTop - 30,
      size: subSize,
      font: fontBold,
      color: rgb(0, 0, 0),
    });
  }

  y = Math.min(storeNameY, headerTop - qrSize - 12) - 12;

  page.drawLine({ start: { x: M, y }, end: { x: pageW - M, y }, thickness: 1.25, color: accent });
  if (isRepeat) {
    // Thank-you line near the top, just under the header rule (+7pt of height).
    const thanks = 'Thank you for being a repeat buyer!';
    page.drawText(thanks, {
      x: centerX(fontBold, thanks, 9.5, centerLineX),
      y: y - 11,
      size: 9.5,
      font: fontBold,
      color: black,
    });
    y -= 11 + 14;
  } else {
    y -= 18;
  }

  // ---- Order meta (left) + Ship To box (right) ------------------------------
  const rightColW = 148;
  const rightColX = pageW - M - rightColW;
  const metaTop = y;

  const dateStr = order.saleDate
    ? new Date(order.saleDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : null;

  const metaRows: [string, string | null][] = [
    ['ORDER #', order.orderNumber],
    ['DATE SOLD', dateStr],
    ['BUYER', order.buyer ?? null],
    ['SALES RECORD #', order.salesRecordNumber],
  ];

  let leftY = metaTop;
  for (const [label, value] of metaRows) {
    if (!value) continue;
    page.drawText(label, { x: M, y: leftY, size: 7, font, color: gray });
    leftY -= 11;
    page.drawText(value, { x: M, y: leftY, size: 9, font: fontBold, color: black });
    leftY -= 13;
  }

  // Ship-to box
  const shipToLines = [
    order.shipTo.name,
    order.shipTo.street1,
    order.shipTo.street2,
    [order.shipTo.city, order.shipTo.state, order.shipTo.zip].filter(Boolean).join(', '),
    order.shipTo.country,
  ].filter((l): l is string => !!l && l.trim().length > 0);

  const boxPad = 8;
  const boxLineHeight = 13;
  const innerW = rightColW - boxPad * 2;
  const wrappedShip = shipToLines.flatMap((line) => wrapText(line, fontBold, 8, innerW).slice(0, 2));
  const boxHeight = boxPad * 2 + 14 + wrappedShip.length * boxLineHeight;
  const boxTop = metaTop;
  const boxBottom = boxTop - boxHeight;

  page.drawRectangle({
    x: rightColX,
    y: boxBottom,
    width: rightColW,
    height: boxHeight,
    color: boxFill,
  });

  let boxY = boxTop - boxPad - 6;
  page.drawText('SHIP TO', { x: rightColX + boxPad, y: boxY, size: 8, font: fontBold, color: accent });
  boxY -= 15;
  for (const line of wrappedShip) {
    page.drawText(line, { x: rightColX + boxPad, y: boxY, size: 8, font: fontBold, color: black });
    boxY -= boxLineHeight;
  }

  y = Math.min(leftY, boxBottom) - 10;

  page.drawLine({ start: { x: M, y }, end: { x: pageW - M, y }, thickness: 0.75, color: lightGray });
  y -= 16;

  // ---- Items ----------------------------------------------------------------
  const imgSize = 32;
  const totalColRight = pageW - M;
  const qtyColRight = totalColRight - 46;
  const textX = M + imgSize + 8;
  const textWidth = qtyColRight - 16 - textX;

  page.drawText('ITEM', { x: M, y, size: 9, font: fontBold, color: accent });
  page.drawText('Qty', { x: rightX(font, 'Qty', 8, qtyColRight), y, size: 8, font, color: gray });
  page.drawText('Total', { x: rightX(font, 'Total', 8, totalColRight), y, size: 8, font, color: gray });
  y -= 12;
  page.drawLine({ start: { x: M, y }, end: { x: pageW - M, y }, thickness: 0.75, color: lightGray });
  y -= 12;

  for (const item of order.items) {
    const rowTop = y;
    const img = await embedItemImage(pdfDoc, item.pictureUrl);
    if (img) {
      const scaled = img.scaleToFit(imgSize, imgSize);
      page.drawImage(img, {
        x: M,
        y: rowTop - imgSize + (imgSize - scaled.height),
        width: scaled.width,
        height: scaled.height,
      });
    }

    const titleLines = wrapText(item.title, font, 10, textWidth).slice(0, 2);
    let ty = rowTop - 11;
    for (const line of titleLines) {
      page.drawText(line, { x: textX, y: ty, size: 10, font, color: black });
      ty -= 13;
    }
    // Removed SKU printing as per user request

    const qtyStr = String(item.quantity);
    const totalStr = fmt$(item.soldFor);
    const qtyColor = item.quantity > 1 ? rgb(0.8, 0, 0) : black;
    
    page.drawText(qtyStr, { x: rightX(fontBold, qtyStr, 10, qtyColRight), y: rowTop - 11, size: 10, font: fontBold, color: qtyColor });
    page.drawText(totalStr, { x: rightX(fontBold, totalStr, 10, totalColRight), y: rowTop - 11, size: 10, font: fontBold, color: black });

    y = rowTop - imgSize - 8;
  }

  page.drawLine({ start: { x: M, y }, end: { x: pageW - M, y }, thickness: 0.75, color: lightGray });
  y -= 16;

  // ---- Shipping service removed per request -------------------------------------

  // ---- Totals -----------------------------------------------------------------
  const totalsLabelRight = totalColRight - 64;
  const totalsRows: [string, number | null][] = [
    ['Subtotal', order.subtotal],
    ['Shipping', order.shippingCost],
    ['Tax', order.tax],
  ];
  for (const [label, val] of totalsRows) {
    if (val === null) continue;
    page.drawText(label, { x: rightX(font, label, 10, totalsLabelRight), y, size: 10, font, color: gray });
    const valStr = fmt$(val);
    page.drawText(valStr, { x: rightX(font, valStr, 10, totalColRight), y, size: 10, font, color: black });
    y -= 14;
  }
  if (order.total !== null) {
    y -= 2;
    page.drawLine({ start: { x: totalsLabelRight - 48, y: y + 12 }, end: { x: totalColRight, y: y + 12 }, thickness: 0.75, color: lightGray });
    const label = 'Total';
    page.drawText(label, { x: rightX(fontBold, label, 13, totalsLabelRight), y, size: 13, font: fontBold, color: black });
    const valStr = fmt$(order.total);
    page.drawText(valStr, { x: rightX(fontBold, valStr, 13, totalColRight), y, size: 13, font: fontBold, color: black });
  }
}

/**
 * Portrait letter packing slip at actual size. Content is 5.25" wide on the left.
 * A second order is placed on its own page.
 */
export async function generatePackingSlipPdf(
  order: PackingSlipOrder,
  secondOrder?: PackingSlipOrder | null
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.catalog.set(
    PDFName.of('ViewerPreferences'),
    pdfDoc.context.obj({ PrintScaling: PDFName.of('None') })
  );

  const createRotatedPage = async (ord: PackingSlipOrder) => {
    // 1. Create a 5x8.5 document
    const tempDoc = await PDFDocument.create();
    const tFont = await tempDoc.embedFont(StandardFonts.Helvetica);
    const tFontBold = await tempDoc.embedFont(StandardFonts.HelveticaBold);
    const tempPage = tempDoc.addPage([SLIP_W, SLIP_H]);
    await drawSlip(tempPage, tempDoc, ord, tFont, tFontBold);
    
    // 2. Embed the 5x8.5 slip into our final 8.5x11 document
    const [embeddedSlip] = await pdfDoc.embedPdf(await tempDoc.save());
    
    // 3. Create the final 8.5x11 page (matches standard Letter size)
    // This prevents the Canon printer from throwing a "paper size mismatch" warning.
    // The content is drawn rotated at the top.
    const FINAL_W = 8.5 * 72;
    const FINAL_H = 11 * 72;
    const page = pdfDoc.addPage([FINAL_W, FINAL_H]);
    
    // 4. Draw the embedded slip rotated 90 degrees CW at the top of the page
    // Keep everything inside the printer's unprintable edge. The slip used to
    // run right to the paper edge, so the right column and header got clipped.
    // Shrink it slightly and inset it SLIP_SAFE_INSET from the top and both sides.
    const s = (FINAL_W - 2 * SLIP_SAFE_INSET) / SLIP_H;
    // Rotated 90 degrees counterclockwise: turned 180 degrees from the old -90
    // placement, about the center of the card region. The physical sheet is a
    // 5in-wide card fed sideways, so only the first PAPER_SHORT points of the
    // page's x axis land on it. The old placement put the slip's top edge at
    // x = PAPER_SHORT - SLIP_SAFE_INSET and ran the slip toward x = 0 (the blank
    // bottom ran off the left of the page). Now the top edge sits at
    // x = SLIP_SAFE_INSET and the slip runs toward larger x (blank bottom runs
    // off the right of the card). The y band is unchanged:
    // FINAL_H - SLIP_SAFE_INSET - SLIP_W * s up to FINAL_H - SLIP_SAFE_INSET.
    // With +90, slip (sx, sy) maps to page (x - sy*s, y + sx*s).
    page.drawPage(embeddedSlip, {
      x: SLIP_SAFE_INSET + SLIP_H * s,
      y: FINAL_H - SLIP_SAFE_INSET - SLIP_W * s,
      xScale: s,
      yScale: s,
      rotate: degrees(90),
    });
  };

  await createRotatedPage(order);
  if (secondOrder) {
    await createRotatedPage(secondOrder);
  }

  return pdfDoc.save();
}
