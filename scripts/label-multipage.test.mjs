// Bulk shipping-label PDFs (one label per page) must print every page, in order,
// on the Y41BT Bluetooth printer. A single-page label must still send exactly once.
// Uses a fake bt-send.py (via a fake python3 on PATH) that saves each payload.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';

let root;
let inbox;
let btDir;
let mod;

/** Tiny PDF with one label per page, each page marked "N of M". */
function makeLabelPdf(dest, pages, tag = '') {
    const marks = Array.from({ length: pages }, (_, i) =>
        `(eBay label ${tag}) show 40 700 moveto (${i + 1} of ${pages}) show showpage /Helvetica findfont 30 scalefont setfont 40 750 moveto`).join(' ');
    execFileSync('gs', ['-q', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', `-sOutputFile=${dest}`, '-c',
        `/Helvetica findfont 30 scalefont setfont 40 750 moveto ${marks}`]);
}

const payloads = () => fs.existsSync(btDir)
    ? fs.readdirSync(btDir).filter((f) => f.endsWith('.bin')).sort().map((f) => fs.readFileSync(path.join(btDir, f)))
    : [];

function resetSends() {
    fs.rmSync(btDir, { recursive: true, force: true });
    fs.mkdirSync(btDir);
    fs.rmSync(process.env.FAKE_BT_COUNT, { force: true });
}

/** The bitmap part of a TSPL payload (after the header). */
function bitmap(payload) {
    const marker = Buffer.from('BITMAP 0,0,100,1200,0,');
    return payload.subarray(payload.indexOf(marker) + marker.length);
}

before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-multipage-'));
    inbox = path.join(root, 'inbox');
    btDir = path.join(root, 'bt');
    const fakeBin = path.join(root, 'bin');
    for (const d of [inbox, btDir, fakeBin, path.join(root, 'downloads')]) fs.mkdirSync(d, { recursive: true });
    // Fake bt-send.py: saves the payload in send order. FAKE_BT_FAIL_NTH=n makes the n-th send fail (Errno 16).
    fs.writeFileSync(path.join(fakeBin, 'python3'), `#!/usr/bin/env bash
n=$(( $(cat "$FAKE_BT_COUNT" 2>/dev/null || echo 0) + 1 )); echo $n > "$FAKE_BT_COUNT"
cat > "$FAKE_BT_DIR/$(printf '%04d' $n).bin"
if [ -n "$FAKE_BT_FAIL_NTH" ] && [ "$n" = "$FAKE_BT_FAIL_NTH" ]; then
  rm -f "$FAKE_BT_DIR/$(printf '%04d' $n).bin"
  echo "BT send error: [Errno 16] Device or resource busy" >&2
  exit 1
fi
exit 0
`, { mode: 0o755 });
    process.env.PATH = `${fakeBin}:${process.env.PATH}`;
    process.env.FAKE_BT_DIR = btDir;
    process.env.FAKE_BT_COUNT = path.join(root, 'bt.count');
    process.env.LABEL_INBOX = inbox;
    process.env.LABEL_WATCH_DIR = path.join(root, 'downloads');
    process.env.LABEL_STATE_PATH = path.join(root, 'printed-labels.json');
    process.env.LABEL_PRINTER_BT_MAC = '28:D4:1E:54:3B:D7';
    process.env.LABEL_BT_GAP_MS = '0';
    mod = await import('./label-print.mjs');
});

after(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

test('a 3-page label PDF sends 3 labels over BT, pages 1, 2, 3 in order', async () => {
    resetSends();
    const pdf = path.join(inbox, 'bulk-3.pdf');
    makeLabelPdf(pdf, 3, 'bulk');
    const result = await mod.printShippingLabel({ file: pdf });
    assert.equal(result.printed, true);
    const sent = payloads();
    assert.equal(sent.length, 3, `expected 3 labels sent, got ${sent.length}`);

    // Render each page on its own and compare with what was sent.
    for (let p = 1; p <= 3; p++) {
        resetSends();
        const single = path.join(root, `page-${p}.pdf`);
        execFileSync('gs', ['-q', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', `-dFirstPage=${p}`, `-dLastPage=${p}`, `-sOutputFile=${single}`, pdf]);
        await mod.printShippingLabel({ file: single });
        const expected = payloads();
        assert.equal(expected.length, 1);
        assert.ok(bitmap(sent[p - 1]).equals(bitmap(expected[0])), `send ${p} is not page ${p} of the bulk PDF`);
    }
    assert.ok(!bitmap(sent[0]).equals(bitmap(sent[1])) && !bitmap(sent[1]).equals(bitmap(sent[2])), 'pages should differ');
});

test('a single-page label PDF still sends exactly one label', async () => {
    resetSends();
    const pdf = path.join(inbox, 'single.pdf');
    makeLabelPdf(pdf, 1, 'single');
    const result = await mod.printShippingLabel({ file: pdf });
    assert.equal(result.printed, true);
    assert.equal(payloads().length, 1);
});

test('a failure on page 2 of 3 is not reported as printed; the retry sends only pages 2 and 3', async () => {
    resetSends();
    const pdf = path.join(inbox, 'bulk-fail.pdf');
    makeLabelPdf(pdf, 3, 'fail');
    process.env.FAKE_BT_FAIL_NTH = '2';
    await assert.rejects(mod.printShippingLabel({ file: pdf }), /page 2 of 3/);
    assert.equal(payloads().length, 1, 'only page 1 went out before the failure');
    delete process.env.FAKE_BT_FAIL_NTH;
    fs.rmSync(process.env.FAKE_BT_COUNT, { force: true });
    const result = await mod.printShippingLabel({ file: pdf });
    assert.equal(result.printed, true);
    assert.equal(payloads().length, 3, 'page 1 must not be sent twice; pages 2 and 3 follow');
});
