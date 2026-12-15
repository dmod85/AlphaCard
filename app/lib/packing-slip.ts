import 'server-only';
import { repeatBuyerLabel } from '@/app/lib/repeat-buyer';
import { embedSlipImage } from '@/app/lib/slip-image';
import { formatSlipDate } from '@/app/lib/slip-date';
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
  /** Set on combined slips so items print under their own order number. */
  orderNumber?: string;
}

export interface PackingSlipOrder {
  orderNumber: string;
  /** Combined shipment: every order on this slip (2+). Unset for a normal slip. */
  orderNumbers?: string[];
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
  return embedSlipImage(pdfDoc, url);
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


/**
 * Filled 5-point star (vector polygon). Path is in local SVG coordinates and
 * drawn at (cx, cy): pdf-lib's drawSvgPath flips Y, so -90° is the upward tip.
 */
function starPath(outerR: number, innerR = outerR * 0.45, points = 5): string {
  const parts: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    parts.push(`${i === 0 ? 'M' : 'L'} ${(r * Math.cos(a)).toFixed(3)} ${(r * Math.sin(a)).toFixed(3)}`);
  }
  return `${parts.join(' ')} Z`;
}

function drawStar(page: PDFPage, cx: number, cy: number, outerR: number, rotationDeg = 0) {
  page.drawSvgPath(starPath(outerR), {
    x: cx,
    y: cy,
    color: rgb(0, 0, 0),
    rotate: degrees(rotationDeg),
  });
}

function drawDiamond(page: PDFPage, cx: number, cy: number, r: number) {
  page.drawSvgPath(`M 0 ${r} L ${r} 0 L 0 ${-r} L ${-r} 0 Z`, { x: cx, y: cy, color: rgb(0, 0, 0) });
}

/** Horizontal rule broken by a filled diamond at its midpoint. Lines stay at 1pt so they don't vanish on the Canon. */
function drawFlourish(page: PDFPage, x1: number, x2: number, cy: number) {
  const ink = rgb(0, 0, 0);
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  if (right - left < 12) return;
  const mid = (left + right) / 2;
  const diamondR = 2.6;
  const gap = 3.4;
  if (mid - gap - left >= 4) {
    page.drawLine({ start: { x: left, y: cy }, end: { x: mid - gap, y: cy }, thickness: 1, color: ink });
  }
  if (right - mid - gap >= 4) {
    page.drawLine({ start: { x: mid + gap, y: cy }, end: { x: right, y: cy }, thickness: 1, color: ink });
  }
  drawDiamond(page, mid, cy, diamondR);
}

/**
 * Place `text` along the upper arc of a circle, each glyph rotated so its top
 * points outward. `radius` is the baseline radius. Returns the start (left,
 * larger) and end (right, smaller) angles in radians, for placing rim stars.
 */
function drawTextOnArc(
  page: PDFPage,
  font: PDFFont,
  text: string,
  cx: number,
  cy: number,
  radius: number,
  size: number,
  tracking = 0
): { start: number; end: number } {
  const ink = rgb(0, 0, 0);
  const chars = Array.from(text);
  const glyphW = chars.map((ch) => font.widthOfTextAtSize(ch, size));
  const total = glyphW.reduce((a, b) => a + b, 0) + tracking * Math.max(0, chars.length - 1);
  let angle = Math.PI / 2 + total / radius / 2;
  const start = angle;
  for (let i = 0; i < chars.length; i++) {
    const w = glyphW[i];
    angle -= w / 2 / radius;
    if (chars[i] !== ' ') {
      const rot = angle - Math.PI / 2;
      page.drawText(chars[i], {
        x: cx + radius * Math.cos(angle) - (w / 2) * Math.cos(rot),
        y: cy + radius * Math.sin(angle) - (w / 2) * Math.sin(rot),
        size,
        font,
        color: ink,
        rotate: degrees((rot * 180) / Math.PI),
      });
    }
    angle -= w / 2 / radius;
    if (i < chars.length - 1) angle -= tracking / radius;
  }
  return { start, end: angle };
}

function wrapAngle(a: number): number {
  const tau = Math.PI * 2;
  return ((a % tau) + tau) % tau;
}

/**
 * Round seal in the header's empty top-left: double black rings, "REPEAT BUYER"
 * curved along the upper rim, filled stars around the lower rim, a large order
 * count in the center, and "ORDERS" under it. Pure black vectors for the Canon.
 * `outerR` is the radius to the outside of the outer stroke.
 */
function drawRepeatBuyerBadge(
  page: PDFPage,
  fontBold: PDFFont,
  cx: number,
  cy: number,
  outerR: number,
  orderCount: number,
  title: string
) {
  const ink = rgb(0, 0, 0);
  const outerStroke = 2;
  const innerStroke = 0.9;
  const outer = outerR - outerStroke / 2;
  const inner = outerR - 10.5;
  page.drawCircle({ x: cx, y: cy, size: outer, borderColor: ink, borderWidth: outerStroke });
  page.drawCircle({ x: cx, y: cy, size: inner, borderColor: ink, borderWidth: innerStroke });

  // Band between the rings: text + stars sit in the middle of it, baseline
  // inset so cap-height stays inside the outer stroke.
  const bandOuter = outer - outerStroke / 2;
  const bandInner = inner + innerStroke / 2;
  const bandMid = (bandOuter + bandInner) / 2;
  const titleSize = 7.5;
  const cap = 0.72;
  const rBaseline = bandMid - (titleSize * cap) / 2;
  const { start, end } = drawTextOnArc(page, fontBold, title, cx, cy, rBaseline, titleSize, 0.35);

  const starR = 2.5;
  const rStar = bandMid;
  const margin = 14 * (Math.PI / 180);
  const a0 = wrapAngle(end - margin);
  const a1 = wrapAngle(start + margin);
  const sweep = wrapAngle(a0 - a1);
  const starCount = 8;
  for (let i = 0; i < starCount; i++) {
    const a = wrapAngle(a0 - ((i + 0.5) / starCount) * sweep);
    drawStar(
      page,
      cx + rStar * Math.cos(a),
      cy + rStar * Math.sin(a),
      starR,
      ((a - Math.PI / 2) * 180) / Math.PI
    );
  }

  const n = String(orderCount);
  const innerUsable = (inner - innerStroke / 2) * 2 * 0.78;
  const nWidthAt10 = fontBold.widthOfTextAtSize(n, 10);
  const nPreferred = n.length <= 1 ? 20 : n.length === 2 ? 17 : 15;
  const nSize = Math.max(10, Math.min(nPreferred, (10 * innerUsable) / Math.max(nWidthAt10, 0.01)));
  const orders = 'ORDERS';
  const ordersWidthAt10 = fontBold.widthOfTextAtSize(orders, 10);
  const ordersSize = Math.max(6.5, Math.min(7, (10 * innerUsable) / Math.max(ordersWidthAt10, 0.01)));
  const gap = 2.4;
  const blockH = nSize * cap + gap + ordersSize * cap;
  // Shift the block a little above geometric center so it doesn't sit on the
  // inner ring, and so the empty upper half of the disc doesn't unbalance it.
  const lift = 2.2;
  const nBaseline = cy + lift + blockH / 2 - nSize * cap;
  const ordersBaseline = nBaseline - gap - ordersSize * cap;
  page.drawText(n, {
    x: cx - fontBold.widthOfTextAtSize(n, nSize) / 2,
    y: nBaseline,
    size: nSize,
    font: fontBold,
    color: ink,
  });
  page.drawText(orders, {
    x: cx - fontBold.widthOfTextAtSize(orders, ordersSize) / 2,
    y: ordersBaseline,
    size: ordersSize,
    font: fontBold,
    color: ink,
  });
}

/** Thank-you banner just under the header rule: italic line between diamond flourishes, plus a 5-star row at 5+ orders. */
function drawThankYouBanner(
  page: PDFPage,
  fontItalic: PDFFont,
  left: number,
  right: number,
  ruleY: number,
  orderCount: number
): number {
  const ink = rgb(0, 0, 0);
  const thanks = 'Thank you for being a repeat buyer!';
  const size = 9.5;
  const textW = fontItalic.widthOfTextAtSize(thanks, size);
  const cx = (left + right) / 2;
  let cursor = ruleY;

  if (orderCount >= 5) {
    cursor -= 10;
    const count = 5;
    const r = 3.7;
    const spacing = 12;
    const start = cx - ((count - 1) * spacing) / 2;
    for (let i = 0; i < count; i++) drawStar(page, start + i * spacing, cursor + 2.4, r);
    cursor -= 3;
  }

  const baseline = cursor - 12;
  page.drawText(thanks, {
    x: cx - textW / 2,
    y: baseline,
    size,
    font: fontItalic,
    color: ink,
  });
  const lineY = baseline + size * 0.32;
  drawFlourish(page, left, cx - textW / 2 - 5, lineY);
  drawFlourish(page, cx + textW / 2 + 5, right, lineY);
  return baseline - 14;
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

// Lowest y (in slip points) a row or total may reach. Anything that would end below this moves to the next page.
export const SLIP_BOTTOM = 14;
// Title lines per item. 2 covers a normal eBay title; more are allowed so a long one is not cut off.
const MAX_TITLE_LINES = 4;

/**
 * Draws one order upright, 5.25" wide, on the left of a portrait letter page.
 * When the items and totals do not fit on one 5 x 8.5 page the slip continues on
 * extra pages (store name, order number and the ITEM header repeat, and every page
 * gets "Page X of Y"). A slip that fits stays on one page and is drawn as before.
 * Returns every page it drew, in order.
 */
async function drawSlip(
  pdfDoc: PDFDocument,
  order: PackingSlipOrder,
  font: PDFFont,
  fontBold: PDFFont
): Promise<PDFPage[]> {
  let page = pdfDoc.addPage([SLIP_W, SLIP_H]);
  const pages: PDFPage[] = [page];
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

  // Repeat-buyer seal in the empty top-left of the header (adds no header
  // height). Pure black vector shapes so it stays clear on a B&W Canon print.
  const repeatCount = order.repeatBuyerOrders ?? 0;
  const isRepeat = repeatCount >= 2;
  y = Math.min(storeNameY, headerTop - qrSize - 12) - 12;
  if (isRepeat) {
    const label = repeatBuyerLabel(repeatCount);
    const nameLeft = centerX(fontBold, order.storeName, storeNameSize, centerLineX);
    const logoLeft = logoImage ? centerLineX - logoSize / 2 : Infinity;
    const maxD = Math.min(Math.min(nameLeft, logoLeft) - 6 - M, headerTop - y - 3);
    const diameter = Math.max(52, Math.min(60, maxD));
    const outerR = diameter / 2;
    drawRepeatBuyerBadge(page, fontBold, M + outerR, headerTop - outerR, outerR, repeatCount, label.badge);
  }

  page.drawLine({ start: { x: M, y }, end: { x: pageW - M, y }, thickness: 1.25, color: accent });
  if (isRepeat) {
    // Thank-you banner under the header rule. 5+ orders add a short star row
    // (~+9pt); 2–4 orders add about the same height as the previous thank-you.
    const fontItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic);
    y = drawThankYouBanner(page, fontItalic, M, pageW - M, y, repeatCount);
  } else {
    y -= 18;
  }

  // ---- Order meta (left) + Ship To box (right) ------------------------------
  const rightColW = 148;
  const rightColX = pageW - M - rightColW;
  const metaTop = y;

  const dateStr = formatSlipDate(order.saleDate);

  const combinedOrders = order.orderNumbers && order.orderNumbers.length > 1 ? order.orderNumbers : null;
  const metaRows: [string, string | null][] = [
    ['ORDER #', combinedOrders ? null : order.orderNumber],
    ['DATE SOLD', dateStr],
    ['BUYER', order.buyer ?? null],
    ['SALES RECORD #', order.salesRecordNumber],
  ];

  let leftY = metaTop;
  if (combinedOrders) {
    // Combined shipment: every order number, one per line.
    page.drawText(`ORDERS (${combinedOrders.length}) - COMBINED SHIPMENT`, { x: M, y: leftY, size: 7, font, color: gray });
    for (const orderNumber of combinedOrders) {
      leftY -= 11;
      page.drawText(orderNumber, { x: M, y: leftY, size: 9, font: fontBold, color: black });
    }
    leftY -= 13;
  }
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

  // Continuation page: store name, order number, rule and the ITEM header again.
  const startNextPage = () => {
    page = pdfDoc.addPage([SLIP_W, SLIP_H]);
    pages.push(page);
    let cy = SLIP_H - TOP;
    page.drawText(order.storeName, {
      x: centerX(fontBold, order.storeName, 13, centerLineX),
      y: cy - 16,
      size: 13,
      font: fontBold,
      color: black,
    });
    cy -= 32;
    const heading = combinedOrders
      ? `COMBINED SHIPMENT (${combinedOrders.length} orders) - continued`
      : `ORDER # ${order.orderNumber} - continued`;
    page.drawText(heading, { x: M, y: cy, size: 9, font: fontBold, color: black });
    cy -= 8;
    page.drawLine({ start: { x: M, y: cy }, end: { x: pageW - M, y: cy }, thickness: 1.25, color: accent });
    cy -= 18;
    page.drawText('ITEM', { x: M, y: cy, size: 9, font: fontBold, color: accent });
    page.drawText('Qty', { x: rightX(font, 'Qty', 8, qtyColRight), y: cy, size: 8, font, color: gray });
    page.drawText('Total', { x: rightX(font, 'Total', 8, totalColRight), y: cy, size: 8, font, color: gray });
    cy -= 12;
    page.drawLine({ start: { x: M, y: cy }, end: { x: pageW - M, y: cy }, thickness: 0.75, color: lightGray });
    y = cy - 12;
  };

  let currentOrder: string | undefined;
  for (const item of order.items) {
    const titleLines = wrapText(item.title, font, 10, textWidth).slice(0, MAX_TITLE_LINES);
    // Tall enough for the photo (32) or the title lines, whichever is bigger, plus the gap. 40 for 1-2 lines, as before.
    const rowHeight = Math.max(imgSize + 8, 11 + 13 * (titleLines.length - 1) + 3 + 8);
    const needsOrderHeader = Boolean(combinedOrders && item.orderNumber && item.orderNumber !== currentOrder);
    if (y - (needsOrderHeader ? 14 : 0) - (rowHeight - 8) < SLIP_BOTTOM) {
      startNextPage();
      currentOrder = undefined; // repeat the order sub-header on the new page
    }
    if (combinedOrders && item.orderNumber && item.orderNumber !== currentOrder) {
      currentOrder = item.orderNumber;
      page.drawText(`Order ${currentOrder}`, { x: M, y: y - 8, size: 8, font: fontBold, color: accent });
      y -= 14;
    }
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

    y = rowTop - rowHeight;
  }

  // The rule and totals need room too; if they do not fit under the last item they go on one more page.
  const totalsRowCount = [order.subtotal, order.shippingCost, order.tax].filter((v) => v !== null).length;
  const totalsHeight = 16 + totalsRowCount * 14 + (order.total !== null ? 2 + 13 : 0);
  if (y - totalsHeight < SLIP_BOTTOM) startNextPage();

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

  if (pages.length > 1) {
    pages.forEach((p, i) => {
      const label = `Page ${i + 1} of ${pages.length}`;
      p.drawText(label, { x: centerX(font, label, 7, centerLineX), y: 5, size: 7, font, color: gray });
    });
  }
  return pages;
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
    await drawSlip(tempDoc, ord, tFont, tFontBold);
    
    // 2. Embed the 5x8.5 slip pages into our final 8.5x11 document (one page for a normal slip,
    // more when a long order continues; each becomes its own sheet, so lp prints them all)
    const slipBytes = await tempDoc.save();
    const slipPageCount = tempDoc.getPageCount();
    const embeddedSlips = await pdfDoc.embedPdf(slipBytes, Array.from({ length: slipPageCount }, (_, i) => i));
    
    // 3. Create the final 8.5x11 page(s) (matches standard Letter size)
    // This prevents the Canon printer from throwing a "paper size mismatch" warning.
    // The content is drawn rotated at the top.
    const FINAL_W = 8.5 * 72;
    const FINAL_H = 11 * 72;
    for (const embeddedSlip of embeddedSlips) {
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
    }
  };

  await createRotatedPage(order);
  if (secondOrder) {
    await createRotatedPage(secondOrder);
  }

  return pdfDoc.save();
}
