// Pure helper: turn Ghostscript's pbmraw output into the TSPL bytes the Y41BT
// prints. No I/O, so it can be unit tested.
//
// Only the first page is sent. A multi-page PDF used to put every page (and
// page 2's PBM header) after the BITMAP command, which declares exactly one
// 100 x 1200 byte image. The printer then saw garbage before PRINT, while
// bt-send.py still exited 0, so the agent logged the label as printed.

export const LABEL_DOTS_W = 800;
export const LABEL_DOTS_H = 1200;

function isSpace(c) {
    return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0b || c === 0x0c;
}

/** First image of a raw PBM (P4) buffer: { width, height, data, extraBytes }. Throws on anything else. */
export function readFirstPbmPage(pbm) {
    if (!Buffer.isBuffer(pbm) || pbm.length < 3 || pbm[0] !== 0x50 || pbm[1] !== 0x34) {
        throw new Error('label bitmap: render is not a PBM (P4) image');
    }
    let i = 2;
    const dims = [];
    while (dims.length < 2) {
        while (i < pbm.length) {
            if (pbm[i] === 0x23) {
                while (i < pbm.length && pbm[i] !== 0x0a) i++; // comment
            } else if (isSpace(pbm[i])) {
                i++;
            } else {
                break;
            }
        }
        const start = i;
        while (i < pbm.length && pbm[i] >= 0x30 && pbm[i] <= 0x39) i++;
        if (start === i) throw new Error('label bitmap: PBM header is incomplete');
        dims.push(Number(pbm.subarray(start, i).toString('ascii')));
    }
    i += 1; // exactly one whitespace byte before the raster
    const [width, height] = dims;
    const size = Math.ceil(width / 8) * height;
    const available = Math.max(0, pbm.length - i);
    if (available < size) {
        throw new Error(`label bitmap truncated: ${available} of ${size} bytes`);
    }
    return { width, height, data: pbm.subarray(i, i + size), extraBytes: available - size };
}

export function buildTsplLabelPayload(pbm) {
    const page = readFirstPbmPage(pbm);
    if (page.width !== LABEL_DOTS_W || page.height !== LABEL_DOTS_H) {
        throw new Error(`label bitmap is ${page.width}x${page.height}, expected ${LABEL_DOTS_W}x${LABEL_DOTS_H}`);
    }
    const bitmapData = Buffer.from(page.data);

    // Invert the colors (PBM uses 1=black, but this printer expects 0=black)
    for (let i = 0; i < bitmapData.length; i++) {
        bitmapData[i] = ~bitmapData[i];
    }

    const header = Buffer.from('SIZE 100 mm, 150 mm\r\nGAP 3 mm, 0 mm\r\nCLS\r\nBITMAP 0,0,100,1200,0,');
    const footer = Buffer.from('\r\nPRINT 1,1\r\n');
    return Buffer.concat([header, bitmapData, footer]);
}
