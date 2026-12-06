// Pure helper: turn Ghostscript's pbmraw output into the TSPL bytes the Y41BT
// prints. No I/O, so it can be unit tested.

export const LABEL_DOTS_W = 800;
export const LABEL_DOTS_H = 1200;

export function buildTsplLabelPayload(pbm) {
    const dimIdx = pbm.indexOf(Buffer.from('800 1200'));
    const bitmapData = Buffer.from(pbm.subarray(dimIdx + 8 + 1));

    // Invert the colors (PBM uses 1=black, but this printer expects 0=black)
    for (let i = 0; i < bitmapData.length; i++) {
        bitmapData[i] = ~bitmapData[i];
    }

    const header = Buffer.from('SIZE 100 mm, 150 mm\r\nGAP 3 mm, 0 mm\r\nCLS\r\nBITMAP 0,0,100,1200,0,');
    const footer = Buffer.from('\r\nPRINT 1,1\r\n');
    return Buffer.concat([header, bitmapData, footer]);
}
