// The label inbox scan used to skip files without a word in the pm2 log: a PDF in the Downloads
// folder whose name has no "ebay"/"label", a copy of a PDF that was already printed, and a brand-new
// file waiting to finish copying all looked the same as "nothing arrived". These tests pin the
// log lines that say what the scan did and why, and that the 5 s loop does not repeat them.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

let root;
let inbox;
let downloads;
let mod;
let lines = [];

const realLog = console.log;
const realErr = console.error;

function capture() {
    lines = [];
    console.log = (...a) => { lines.push(a.join(' ')); };
    console.error = (...a) => { lines.push(a.join(' ')); };
}
function release() {
    console.log = realLog;
    console.error = realErr;
}
async function scan(times = 1) {
    capture();
    try {
        for (let i = 0; i < times; i++) await mod.scanNewLabels();
    } finally {
        release();
    }
    return lines.filter((l) => l.startsWith('[label]'));
}

before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-scan-log-'));
    inbox = path.join(root, 'inbox');
    downloads = path.join(root, 'downloads');
    fs.mkdirSync(inbox);
    fs.mkdirSync(downloads);
    process.env.LABEL_INBOX = inbox;
    process.env.LABEL_WATCH_DIR = downloads;
    process.env.LABEL_STATE_PATH = path.join(root, 'printed-labels.json');
    // A state file from an earlier run, so this is not the first start (which leaves old files alone).
    fs.writeFileSync(process.env.LABEL_STATE_PATH, JSON.stringify({ __printedHashes: {} }));
    mod = await import('./label-print.mjs');
});

after(() => {
    release();
    fs.rmSync(root, { recursive: true, force: true });
});

test('the first scan after a restart says which folders it watches, even when it is not the very first run', async () => {
    const out = await scan(1);
    assert.ok(out.some((l) => l.includes('watching') && l.includes(inbox) && l.includes(downloads)), out.join('\n'));
});

test('a PDF in the Downloads folder without "ebay" or "label" in its name is reported once, not silently dropped', async () => {
    fs.writeFileSync(path.join(downloads, 'Pitney Bowes shipment.pdf'), '%PDF-1.4 not a label name');
    const out = await scan(4);
    const hits = out.filter((l) => l.includes('Pitney Bowes shipment.pdf'));
    assert.equal(hits.length, 1, 'expected exactly one line about the ignored file:\n' + out.join('\n'));
    assert.match(hits[0], /ignored/i);
    assert.match(hits[0], /ebay|label/i, 'the line must say what the name needs');
});

test('a new file in the inbox logs that it was seen and is waiting for the copy to finish, once', async () => {
    const file = path.join(inbox, 'brand-new.pdf');
    fs.writeFileSync(file, '%PDF-1.4 new file one');
    const out = await scan(1);
    const hits = out.filter((l) => l.includes('brand-new.pdf'));
    assert.equal(hits.length, 1, out.join('\n'));
    assert.match(hits[0], /waiting/i);
    // Same size and mtime on the next look: still pending, no repeat line.
    const again = await scan(1);
    assert.equal(again.filter((l) => l.includes('brand-new.pdf') && /waiting/i.test(l)).length, 0, again.join('\n'));
});

test('a copy of a PDF that was already printed from another file is skipped with a log line that names both files', async () => {
    const bytes = Buffer.from('%PDF-1.4 same label bytes for the duplicate test');
    const original = path.join(inbox, 'original-label.pdf');
    const copy = path.join(inbox, 'original-label (1).pdf');
    fs.writeFileSync(original, bytes);
    fs.writeFileSync(copy, bytes);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    const state = JSON.parse(fs.readFileSync(process.env.LABEL_STATE_PATH, 'utf8'));
    state.__printedHashes[hash] = { at: Date.now() - 60_000, path: original };
    state[original] = fs.statSync(original).mtimeMs; // already seen
    fs.writeFileSync(process.env.LABEL_STATE_PATH, JSON.stringify(state));
    const out = await scan(3); // waiting, then the duplicate decision, then seen
    const hits = out.filter((l) => l.includes('original-label (1).pdf'));
    const skip = hits.find((l) => /skipp|duplicate|already printed/i.test(l));
    assert.ok(skip, 'no line says the copy was skipped:\n' + out.join('\n'));
    assert.ok(skip.includes('original-label.pdf'), 'the line must name the earlier copy it matched');
    const later = await scan(2);
    assert.equal(later.filter((l) => l.includes('original-label (1).pdf')).length, 0, 'skipped file must not log on every 5 s scan');
});
