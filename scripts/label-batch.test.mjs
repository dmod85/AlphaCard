// Batch label drops: 3 shipping labels landing in the inbox together must all
// reach the Bluetooth printer, one at a time, and only count as printed after
// the BT send succeeds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';

const ORDERS = ['08-15539-28348', '21-15514-46956', '09-15537-58107'];
let root;
let inbox;
let fakeBin;
let btLog;
let mod;
let advanceClock;

function makeLabelPdf(dest, order) {
    execFileSync('gs', ['-q', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', `-sOutputFile=${dest}`, '-c',
        `/Helvetica findfont 30 scalefont setfont 40 700 moveto (eBay label) show 40 650 moveto (${order}) show showpage`]);
}

function dropThree() {
    for (const order of ORDERS) makeLabelPdf(path.join(inbox, `eBay label ${order}.pdf`), order);
}

function sends() {
    if (!fs.existsSync(btLog)) return [];
    return fs.readFileSync(btLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function state() {
    try { return JSON.parse(fs.readFileSync(process.env.LABEL_STATE_PATH, 'utf8')); } catch { return {}; }
}

async function scan(times = 1) {
    const printed = [];
    for (let i = 0; i < times; i++) printed.push(...(await mod.scanNewLabels()));
    return printed.map((f) => path.basename(f));
}

before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-batch-'));
    inbox = path.join(root, 'inbox');
    fakeBin = path.join(root, 'bin');
    btLog = path.join(root, 'bt.jsonl');
    fs.mkdirSync(inbox);
    fs.mkdirSync(fakeBin);
    fs.mkdirSync(path.join(root, 'downloads'));
    // Fake bt-send.py: logs start/end so the test can see overlapping sends.
    // FAKE_BT_FAIL_NTH=n: the n-th send fails with Errno 16 (busy).
    fs.writeFileSync(path.join(fakeBin, 'python3'), `#!/usr/bin/env bash
payload=$(mktemp)
cat > "$payload"
start=$(date +%s.%N)
sleep 0.4
end=$(date +%s.%N)
sum=$(md5sum "$payload" | cut -c1-8)
n=$(( $(cat "$FAKE_BT_COUNT" 2>/dev/null || echo 0) + 1 )); echo $n > "$FAKE_BT_COUNT"
if [ -n "$FAKE_BT_FAIL_NTH" ] && [ "$n" = "$FAKE_BT_FAIL_NTH" ]; then
  printf '{"md5":"%s","start":%s,"end":%s,"ok":false}\\n' "$sum" "$start" "$end" >> "$FAKE_BT_LOG"
  rm -f "$payload"
  echo "BT send error: [Errno 16] Device or resource busy" >&2
  exit 1
fi
printf '{"md5":"%s","start":%s,"end":%s,"ok":true}\\n' "$sum" "$start" "$end" >> "$FAKE_BT_LOG"
rm -f "$payload"
exit 0
`, { mode: 0o755 });
    process.env.PATH = `${fakeBin}:${process.env.PATH}`;
    process.env.FAKE_BT_LOG = btLog;
    process.env.FAKE_BT_COUNT = path.join(root, 'bt.count');
    process.env.LABEL_INBOX = inbox;
    process.env.LABEL_WATCH_DIR = path.join(root, 'downloads');
    process.env.LABEL_STATE_PATH = path.join(root, 'printed-labels.json');
    process.env.LABEL_PRINTER_BT_MAC = '28:D4:1E:54:3B:D7';
    // No post-send gap in the older tests, so they stay fast on the real clock.
    process.env.LABEL_BT_GAP_MS = '0';
    // Controllable clock so the 45 s Bluetooth retry backoff can pass instantly.
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    advanceClock = (ms) => { offset += ms; };
    mod = await import('./label-print.mjs');
    await scan(1); // startup scan: empty inbox, writes the state file
});

after(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

function resetInbox() {
    for (const f of fs.readdirSync(inbox)) fs.unlinkSync(path.join(inbox, f));
    fs.rmSync(btLog, { force: true });
    fs.rmSync(process.env.FAKE_BT_COUNT, { force: true });
    fs.rmSync(process.env.LABEL_STATE_PATH, { force: true });
}

function labelName(order) {
    return `eBay label ${order}.pdf`;
}

function markedPrinted(order) {
    return typeof state()[path.join(inbox, labelName(order))] === 'number';
}

/**
 * Fake clock for the post-send Bluetooth gap. Time only moves when the code
 * sleeps, so the 8 s gap costs no real time. Every wait is logged to `waits`.
 */
function fakeGapClock() {
    let t = 0;
    const waits = [];
    return {
        waits,
        now: () => t,
        sleep: async (ms) => { waits.push({ at: t, ms }); t += ms; },
    };
}

function assertNoOverlap(log) {
    for (let i = 1; i < log.length; i++) {
        assert.ok(log[i].start >= log[i - 1].end, `send ${i + 1} started before send ${i} finished`);
    }
}

test('3 labels dropped together: all 3 are sent over BT, strictly one at a time', async () => {
    resetInbox();
    await scan(1); // startup scan with an empty inbox
    dropThree();
    const printed = await scan(3); // 1st look = waiting (stability), 2nd = print
    assert.deepEqual(printed.sort(), ORDERS.map(labelName).sort());
    const log = sends();
    assert.equal(log.filter((s) => s.ok).length, 3, 'three BT sends');
    assert.equal(new Set(log.map((s) => s.md5)).size, 3, 'three different labels');
    assertNoOverlap(log);
    for (const order of ORDERS) assert.ok(markedPrinted(order), `${order} marked printed`);
});

test('3 label prints started at the same moment (e.g. reprint queue + watcher) never overlap on BT', async () => {
    resetInbox();
    dropThree();
    await Promise.all(ORDERS.map((o) => mod.printShippingLabel({ file: path.join(inbox, labelName(o)), force: true })));
    const log = sends();
    assert.equal(log.length, 3);
    assertNoOverlap(log);
});

test('batch of 3 where one BT send is busy: the other 2 print, the busy one is not marked printed and prints on its retry', async () => {
    resetInbox();
    await scan(1);
    dropThree();
    process.env.FAKE_BT_FAIL_NTH = '2';
    const printed = await scan(3);
    delete process.env.FAKE_BT_FAIL_NTH;
    assert.equal(printed.length, 2, 'only the two confirmed sends are reported printed');
    const log = sends();
    assert.equal(log.length, 3);
    assert.equal(log.filter((s) => !s.ok).length, 1);
    const failedIndex = log.findIndex((s) => !s.ok);
    const failedOrder = [...ORDERS].sort()[failedIndex]; // readdir order = name order
    assert.ok(!markedPrinted(failedOrder), `${failedOrder} must not be marked printed after a failed send`);
    for (const order of ORDERS.filter((o) => o !== failedOrder)) assert.ok(markedPrinted(order));

    // Backoff not elapsed yet: no new send.
    await scan(2);
    assert.equal(sends().length, 3);

    // After the 45 s backoff the failed label is retried and confirmed.
    advanceClock(46_000);
    const retried = await scan(3);
    assert.deepEqual(retried, [labelName(failedOrder)]);
    assert.equal(sends().length, 4);
    assert.ok(sends()[3].ok);
    assert.ok(markedPrinted(failedOrder));
});

test('re-dropping an already-printed label (delete, then drop the same PDF again) prints it again', async () => {
    resetInbox();
    await scan(1);
    const file = path.join(inbox, labelName(ORDERS[0]));
    makeLabelPdf(file, ORDERS[0]);
    assert.deepEqual(await scan(3), [labelName(ORDERS[0])]);
    assert.equal(sends().length, 1);

    const sameBytes = fs.readFileSync(file); // the very same PDF, e.g. moved out and back
    fs.unlinkSync(file);
    await scan(1);
    fs.writeFileSync(file, sameBytes);
    const again = await scan(3);
    assert.deepEqual(again, [labelName(ORDERS[0])], 'the re-dropped label should print again');
    assert.equal(sends().length, 2);
});

test('re-dropping an already-printed label by overwriting it in place prints it again', async () => {
    resetInbox();
    await scan(1);
    const file = path.join(inbox, labelName(ORDERS[1]));
    makeLabelPdf(file, ORDERS[1]);
    assert.deepEqual(await scan(3), [labelName(ORDERS[1])]);
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(file, later, later);
    const again = await scan(3);
    assert.deepEqual(again, [labelName(ORDERS[1])], 'the overwritten label should print again');
    assert.equal(sends().length, 2);
});

test('3-label batch: after each Bluetooth send the printer gets at least the LABEL_BT_GAP_MS gap (default 8 s), on a fake clock', async () => {
    resetInbox();
    await scan(1);
    dropThree();
    const clock = fakeGapClock();
    mod.setLabelBtGapClockForTests(clock);
    delete process.env.LABEL_BT_GAP_MS; // default
    try {
        const printed = await scan(3);
        assert.equal(printed.length, 3);
    } finally {
        process.env.LABEL_BT_GAP_MS = '0';
        mod.setLabelBtGapClockForTests(null);
    }
    assert.equal(sends().length, 3);
    assert.equal(clock.waits.length, 3, 'one gap after each of the 3 sends');
    for (const w of clock.waits) assert.equal(w.ms, 8000, 'default gap is 8000 ms');
    // The 2nd and 3rd sends cannot start until the gap after the previous send is over.
    for (let i = 1; i < clock.waits.length; i++) {
        const gapBetween = clock.waits[i].at - clock.waits[i - 1].at;
        assert.ok(gapBetween >= 8000, `gap between sends ${i} and ${i + 1} was ${gapBetween} ms`);
    }
    assertNoOverlap(sends());
});

test('LABEL_BT_GAP_MS: 0 disables the gap, a custom value is used, junk falls back to 8 s', () => {
    assert.equal(mod.resolveLabelBtGapMs('0'), 0);
    assert.equal(mod.resolveLabelBtGapMs('3000'), 3000);
    assert.equal(mod.resolveLabelBtGapMs(undefined), 8000);
    assert.equal(mod.resolveLabelBtGapMs(''), 8000);
    assert.equal(mod.resolveLabelBtGapMs('soon'), 8000);
    assert.equal(mod.resolveLabelBtGapMs('-5'), 8000);
});
