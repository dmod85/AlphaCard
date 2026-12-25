import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { printAlerts } from './print-alerts.mjs';
import { resolveLabelMatch, resolveLabelOrders, LABEL_SALES_SCAN_LIMIT } from './label-match.mjs';
import { loadLabelMatchRows } from './label-lookup.mjs';
import { buildTsplLabelPayload } from './label-tspl.mjs';
import { decideLabelRetry, isRetryableLabelError, recordLabelFailure, LABEL_RETRY_MAX_ATTEMPTS } from './label-retry.mjs';
import { supabaseLookupError, retryTransient } from './supabase-error.mjs';

// Prints a carrier shipping label onto the Bluetooth thermal printer
// (Y41BT / KNAON, 100mm x 150mm). Packing slips stay on the Canon.
//
//   npm run print-label -- "C:\path\to\label.pdf"
//   npm run print-label -- 14-15198-21993
//   npm run print-label -- "C:\path\to\label.pdf" pdf-only
//
// eBay does not hand this app the label file. Drop the PDF eBay gives you
// into labels\inbox, or into the watch folder (Downloads, or LABEL_WATCH_DIR),
// and the print agent sends it to the label printer. A matching order number
// is found by the tracking number in the file name or in the PDF text.
//
// Bluetooth pacing (Pi): after each successful Bluetooth send the agent keeps
// the printer lock for LABEL_BT_GAP_MS (default 8000 ms, 0 disables) so the
// Y41BT can finish printing before the next label is sent. bt-send.py also
// half-closes and drains the socket for LABEL_BT_DRAIN_MS (default 2500 ms)
// before closing it.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_PATH = process.env.LABEL_STATE_PATH?.trim() || path.join(repoRoot, 'logs', 'printed-labels.json');
const FIT_SCRIPT = path.join(repoRoot, 'scripts', 'fit-shipping-label.py');

function loadEnvLocal() {
    const envPath = path.join(repoRoot, '.env.local');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
        if (match && !process.env[match[1]]) {
            process.env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '');
        }
    }
}

function labelPrinterName() {
    return process.env.LABEL_PRINTER_NAME?.trim() || 'Y41BT Label';
}

function inboxDir() {
    return process.env.LABEL_INBOX?.trim() || path.join(repoRoot, 'labels', 'inbox');
}

function downloadsDir() {
    return process.env.LABEL_WATCH_DIR?.trim() || path.join(os.homedir(), 'Downloads');
}

function run(cmd, args) {
    return new Promise((resolve) => {
        execFile(cmd, args, { timeout: 60000 }, (err, stdout, stderr) => {
            resolve({
                code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
                stdout: stdout || '',
                stderr: stderr || err?.message || '',
            });
        });
    });
}

async function fitLabel(src, dest, force) {
    const args = [FIT_SCRIPT, src, dest];
    if (force) args.push('--force');
    const result = await run('python', args);
    return { ok: result.code === 0, skip: result.code === 2, detail: (result.stdout || result.stderr).trim() };
}

// Gap after each Bluetooth send, while the printer lock is still held. The
// Y41BT can drop a job that arrives while it is still printing the previous
// one: 3 labels sent back-to-back all logged "sent via BT", but only 2 came
// out (2026-12-09). LABEL_BT_GAP_MS sets the gap in ms (default 8000, 0 = off).
export const DEFAULT_LABEL_BT_GAP_MS = 8000;

export function resolveLabelBtGapMs(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_LABEL_BT_GAP_MS;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_LABEL_BT_GAP_MS;
    return Math.floor(n);
}

// Clock used for the gap. Tests swap in a fake clock so the gap costs no real time.
const realLabelBtGapClock = {
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
let labelBtGapClock = realLabelBtGapClock;

/** Test hook: pass a fake { sleep(ms) } clock, or null to restore the real one. */
export function setLabelBtGapClockForTests(clock) {
    labelBtGapClock = clock || realLabelBtGapClock;
}

// One Bluetooth send at a time, process-wide. The inbox scan prints its files
// one by one, but the reprint queue (printQueuedLabels) and the scan can run at
// the same moment, and two RFCOMM connections to the Y41BT at once fail with
// Errno 16 "Device or resource busy" or drop a label. Every label send (BT or
// lp fallback) waits for the previous one to finish.
let labelSendChain = Promise.resolve();
function withLabelPrinterLock(task) {
    const run = labelSendChain.then(task, task);
    labelSendChain = run.then(() => {}, () => {});
    return run;
}

// Bulk label PDFs have one label per page. Each page is rendered on its own and
// sent as its own label, in page order. A page that was sent is remembered (by
// path, size and mtime) so a retry after a Bluetooth glitch continues with the
// next page instead of printing earlier pages twice. In memory only: a restart
// of the agent forgets it.
const labelPageProgress = new Map();

/** Number of pages in a PDF (Ghostscript). Falls back to 1 if it cannot be read. */
async function pdfPageCount(filePath) {
    const safe = filePath.replace(/\\/g, '/').replace(/[()]/g, (c) => '\\' + c);
    const result = await run('gs', [
        '-q', '-dNODISPLAY', '-dNOSAFER', '--permit-file-read=' + filePath,
        '-c', `(${safe}) (r) file runpdfbegin pdfpagecount = quit`,
    ]);
    const n = Number(String(result.stdout).trim().split(/\s+/).pop());
    return Number.isInteger(n) && n >= 1 ? n : 1;
}

async function printPdf(filePath) {
    const sumatra = process.env.SUMATRA_PATH;
    const printer = labelPrinterName();
    if (process.platform === 'win32' && (!sumatra || !fs.existsSync(sumatra))) {
        throw new Error(`SumatraPDF not found at ${sumatra || '(SUMATRA_PATH unset)'}`);
    }
    if (process.platform === 'win32') {
        return new Promise((resolve, reject) => {
            execFile(
                sumatra,
                ['-print-to', printer, '-print-settings', 'fit,portrait,paper=100mm x 150mm', '-silent', '-exit-when-done', filePath],
                { timeout: 60000 },
                (err, _stdout, stderr) => {
                    if (err) reject(new Error(stderr || err.message));
                    else resolve();
                }
            );
        });
    }

    // Linux path — async so we can await the bbox detection pass
    // Unique per print: two prints in the same millisecond must not share files.
    const tsplPath = path.join(os.tmpdir(), `thermal-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.bin`);
    const pbmPath = `${tsplPath}.pbm`;
    const btMac = process.env.LABEL_PRINTER_BT_MAC?.trim();
    const btChannel = process.env.LABEL_PRINTER_BT_CHANNEL?.trim() || '1';

    // --- Pass 1: detect actual content bounding box ---
    // gs -sDEVICE=bbox writes "%%BoundingBox: x1 y1 x2 y2" to stderr
    // One page per render. Rendering every page into one PBM used to append
    // page 2 (and its PBM header) to the bitmap (see label-tspl.mjs), so the
    // printer got garbage and printed nothing.
    await printPdfPages(filePath, tsplPath, pbmPath, btMac, btChannel);
}

/** Render and send every page of a label PDF, in order, one label per page. */
async function printPdfPages(filePath, tsplPath, pbmPath, btMac, btChannel) {
    const pageCount = await pdfPageCount(filePath);
    let stat = null;
    try { stat = fs.statSync(filePath); } catch {}
    const progress = labelPageProgress.get(filePath);
    let firstPage = 1;
    if (progress && stat && progress.size === stat.size && progress.mtime === stat.mtimeMs && progress.nextPage <= pageCount) {
        firstPage = progress.nextPage;
        console.log(`[label] ${path.basename(filePath)}: resuming at page ${firstPage} of ${pageCount}`);
    }
    if (pageCount > 1) console.log(`[label] ${path.basename(filePath)} has ${pageCount} pages; printing each page as its own label`);
    for (let page = firstPage; page <= pageCount; page++) {
        try {
            await printPdfPage(filePath, page, tsplPath, pbmPath, btMac, btChannel);
        } catch (err) {
            // Pages before this one are already printed: remember them for the retry.
            if (stat && page > 1) labelPageProgress.set(filePath, { size: stat.size, mtime: stat.mtimeMs, nextPage: page });
            if (pageCount > 1) {
                throw new Error(`page ${page} of ${pageCount} failed (${page - 1} page(s) already sent): ${err.message || err}`);
            }
            throw err;
        }
        if (pageCount > 1) console.log(`[label] sent page ${page} of ${pageCount} of ${path.basename(filePath)}`);
        if (stat) labelPageProgress.set(filePath, { size: stat.size, mtime: stat.mtimeMs, nextPage: page + 1 });
    }
    labelPageProgress.delete(filePath);
}

async function printPdfPage(filePath, pageNumber, tsplPath, pbmPath, btMac, btChannel) {
    const firstPageOnly = [`-dFirstPage=${pageNumber}`, `-dLastPage=${pageNumber}`];
    const bboxResult = await run('gs', [
        '-q', '-dBATCH', '-dNOPAUSE', '-dSAFER', ...firstPageOnly, '-sDEVICE=bbox', filePath
    ]);
    const bboxMatch = (bboxResult.stderr || '').match(/%%BoundingBox:\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/);

    // Label canvas in PDF points (exactly 800x1200 pixels at 203 DPI)
    const LABEL_W_PT = (800 / 203) * 72;
    const LABEL_H_PT = (1200 / 203) * 72;

    let gsRenderArgs;
    if (bboxMatch) {
        const [x1, y1, x2, y2] = bboxMatch.slice(1).map(Number);
        const bboxW = x2 - x1;
        const bboxH = y2 - y1;
        const scale = Math.min(LABEL_W_PT / bboxW, LABEL_H_PT / bboxH) * 0.96;
        // Center the scaled content on the label
        const scaledW = bboxW * scale;
        const scaledH = bboxH * scale;
        const offsetX = (LABEL_W_PT - scaledW) / 2 / scale;
        const offsetY = (LABEL_H_PT - scaledH) / 2 / scale;
        const psSetup = `<</Install { ${scale} ${scale} scale ${offsetX - x1} ${offsetY - y1} translate }>> setpagedevice`;
        console.log(`[label] bbox ${bboxW.toFixed(0)}x${bboxH.toFixed(0)}pt -> scale ${scale.toFixed(3)}`);
        gsRenderArgs = [
            '-q', '-dQUIET', '-dSAFER', '-dBATCH', '-dNOPAUSE', ...firstPageOnly,
            '-sDEVICE=pbmraw', '-r203', '-g800x1200', '-dFIXEDMEDIA',
            `-sOutputFile=${pbmPath}`,
            '-c', psSetup,
            '-f', filePath,
        ];
    } else {
        console.log('[label] no bbox detected, using dPDFFitPage fallback');
        gsRenderArgs = [
            '-q', '-dQUIET', '-dSAFER', '-dBATCH', '-dNOPAUSE', ...firstPageOnly,
            '-sDEVICE=pbmraw', '-r203', '-g800x1200', '-dPDFFitPage',
            `-sOutputFile=${pbmPath}`,
            '-c', '<</Install {1.0 1.0 scale}>> setpagedevice',
            '-f', filePath,
        ];
    }

    // --- Pass 2: render to PBM raster ---
    await new Promise((resolve, reject) => {
        execFile('gs', gsRenderArgs, { timeout: 60000 }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            if (!fs.existsSync(pbmPath)) return reject(new Error(`Ghostscript failed to generate PBM for ${filePath}. STDOUT: ${stdout} STDERR: ${stderr}`));
            resolve();
        });
    });

    // --- Build TSPL payload ---
    // Throws (hard failure -> Discord alert) if the render is not exactly one
    // 800x1200 page, instead of sending a bad payload that "succeeds".
    const pbm = fs.readFileSync(pbmPath);
    let tsplData;
    try {
        tsplData = buildTsplLabelPayload(pbm);
    } finally {
        try { fs.unlinkSync(pbmPath); } catch {}
    }
    fs.writeFileSync(tsplPath, tsplData);

    // --- Send to printer (one at a time) ---
    await withLabelPrinterLock(() => sendTsplToPrinter(tsplData, tsplPath, btMac, btChannel));
}

async function sendTsplToPrinter(tsplData, tsplPath, btMac, btChannel) {
    const printer = labelPrinterName();
    if (btMac) {
        // Direct Bluetooth socket via Python (no root/dialout needed)
        await new Promise((resolve, reject) => {
            const btSendScript = path.join(repoRoot, 'scripts', 'bt-send.py');
            const btProc = spawn('python3', [btSendScript, btMac, btChannel], { stdio: ['pipe', 'pipe', 'pipe'] });
            let btErr = '';
            btProc.stderr?.on('data', (d) => { btErr += String(d); });
            btProc.stdin.write(tsplData);
            btProc.stdin.end();
            btProc.on('close', (code) => {
                try { fs.unlinkSync(tsplPath); } catch {}
                if (code === 0) {
                    console.log(`[label] sent ${tsplData.length} bytes via BT to ${btMac}`);
                    const gapMs = resolveLabelBtGapMs(process.env.LABEL_BT_GAP_MS);
                    if (gapMs > 0) {
                        console.log(`[label] holding the Bluetooth printer for ${gapMs} ms so it can finish this label`);
                        labelBtGapClock.sleep(gapMs).then(resolve, resolve);
                    } else {
                        resolve();
                    }
                } else {
                    reject(new Error(`BT send failed (exit ${code}): ${btErr.trim()}`));
                }
            });
            btProc.on('error', (e) => {
                try { fs.unlinkSync(tsplPath); } catch {}
                reject(new Error(`bt-send.py spawn error: ${e.message}`));
            });
        });
    } else {
        // Fallback: use lp/CUPS if no BT MAC is configured
        await new Promise((resolve, reject) => {
            execFile('lp', ['-d', printer, tsplPath], { timeout: 30000 }, (err, _out, stderr) => {
                try { fs.unlinkSync(tsplPath); } catch {}
                if (err) reject(new Error(stderr || err.message));
                else resolve();
            });
        });
    }
}

function readState() {
    try {
        return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    } catch {
        return null;
    }
}

function writeState(state) {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function isPdfMagic(filePath) {
    try {
        const buf = Buffer.alloc(4);
        const fd = fs.openSync(filePath, 'r');
        fs.readSync(fd, buf, 0, 4, 0);
        fs.closeSync(fd);
        return buf.toString('ascii') === '%PDF';
    } catch {
        return false;
    }
}

// Why the scan skipped a file is logged once per file, so a quiet pm2 log never hides a dropped label.
const loggedScanNotes = new Set();
function logScanNoteOnce(key, message) {
    if (loggedScanNotes.has(key)) return;
    loggedScanNotes.add(key);
    console.log(message);
}
let watchFoldersAnnounced = false;

function listPdfs(dir, requireFilter = false) {
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir)
        .filter((name) => {
            const lower = name.toLowerCase();
            if (/packing[-_ ]?slip/i.test(name)) return false;
            if (requireFilter) {
                // Downloads folder: must be a .pdf with ebay/label in the name
                const wanted = lower.endsWith('.pdf') && (lower.includes('ebay') || lower.includes('label'));
                if (!wanted && lower.endsWith('.pdf')) {
                    logScanNoteOnce(`ignored:${path.join(dir, name)}`, `[label] ignored ${name} in ${dir}: the file name needs "ebay" or "label" in it (rename it, or drop it in ${inboxDir()})`);
                }
                return wanted;
            }
            // Inbox folder: accept .pdf files OR any extensionless file that is actually a PDF
            if (lower.endsWith('.pdf')) return true;
            if (!lower.includes('.')) return isPdfMagic(path.join(dir, name));
            return false;
        })
        .map((name) => path.join(dir, name));
}

function watchedPdfs() {
    const inbox = listPdfs(inboxDir(), false); // Print any PDF placed in the dedicated inbox
    const downloads = listPdfs(downloadsDir(), true); // Strict filter for the noisy Downloads folder
    return [...new Set([...inbox, ...downloads])];
}

async function pdfText(filePath) {
    if (process.platform !== 'win32') {
        const result = await run('pdftotext', [filePath, '-']);
        if (result.stderr) console.error(`[label] pdftotext error on ${path.basename(filePath)}:`, result.stderr);
        
        let text = result.stdout || '';
        
        // If pdftotext returned nothing, it's an image. Fall back to OCR!
        if (!text.trim()) {
            const pngBase = path.join(os.tmpdir(), `ocr-${Date.now()}`);
            await run('pdftoppm', ['-r', '300', '-png', '-singlefile', filePath, pngBase]);
            const pngPath = `${pngBase}.png`;
            if (fs.existsSync(pngPath)) {
                const ocr = await run('tesseract', [pngPath, 'stdout']);
                text = ocr.stdout || '';
                try { fs.unlinkSync(pngPath); } catch {}
            }
        }
        return text;
    }
    const result = await run('python', [
        '-c',
        'import sys,pypdfium2 as p; d=p.PdfDocument(sys.argv[1]); print("\\n".join((pg.get_textpage().get_text_bounded() or "") for pg in d))',
        filePath,
    ]);
    if (result.stderr) console.error(`[label] python pdf error on ${path.basename(filePath)}:`, result.stderr);
    return result.stdout || '';
}

export async function findLabelPdf({ tracking, orderNumber } = {}) {
    const needles = [tracking, orderNumber].filter(Boolean).map((value) => String(value).replace(/\s+/g, ''));
    const files = watchedPdfs().sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const filePath of files.slice(0, 40)) {
        const base = path.basename(filePath).replace(/\s+/g, '');
        if (needles.some((needle) => needle && base.includes(needle))) return filePath;
    }
    if (needles.length === 0) return null;
    for (const filePath of files.slice(0, 15)) {
        const text = (await pdfText(filePath)).replace(/\s+/g, '');
        if (needles.some((needle) => text.includes(needle))) return filePath;
    }
    return null;
}

export async function printShippingLabel({ file, tracking, orderNumber, dry = false, force = false } = {}) {
    loadEnvLocal();
    fs.mkdirSync(inboxDir(), { recursive: true });
    const src = file || (await findLabelPdf({ tracking, orderNumber }));
    if (!src) {
        return {
            printed: false,
            reason: `No shipping-label PDF found for this order. Download it from eBay into ${inboxDir()} or ${downloadsDir()}, then run the command again.`,
        };
    }
    const dest = src; // Bypass the Python cropping script entirely on Linux!
    // The Zebra CUPS driver automatically crops and rasterizes PDFs for us!
    
    if (dry) {
        return { printed: false, pdf: dest, source: src, reason: `PDF only. Not sent to the label printer. Written to ${dest}` };
    }
    await printPdf(dest);
    return { printed: true, source: src, printer: labelPrinterName() };
}

// One scan at a time. A label print takes longer than the 5s poll, and a
// second pass used to send the same PDF again before the first pass recorded it.
let scanBusy = false;
const labelWaiting = new Map();
/** In-memory BT retry state. A process restart drops this and the next scan re-attempts. */
const labelRetries = new Map();

// printedHashes maps a content hash to { at, path } (older state files stored a
// bare timestamp). A hash only counts as a duplicate when it was printed from a
// DIFFERENT file that is still in the watched folders (e.g. the same label in
// the inbox and in Downloads). The same path dropped again, or the same bytes
// dropped again after the earlier copy was removed, is a deliberate re-drop and
// prints again (label and slip). Legacy entries (bare timestamps, written
// before the path was stored) still count as duplicates.
export function isDuplicateCopy(hash, printedHashes, filePath, pathExists = fs.existsSync, recordedMtime = undefined) {
    const entry = hash ? printedHashes?.[hash] : undefined;
    if (!entry) return false;
    const printedPath = typeof entry === 'object' ? entry.path : undefined;
    if (!printedPath) {
        // Legacy entry (bare timestamp). If this same path was recorded before
        // and its mtime changed, it was dropped again: print it.
        return typeof recordedMtime !== 'number';
    }
    if (printedPath === filePath) return false;
    return Boolean(pathExists(printedPath));
}

export function decideLabelScan({ recordedMtime, size, mtime, pending, hash, printedHashes, filePath, pathExists }) {
    if (size === 0) return { type: 'ignore' }; // Ignore 0-byte files (still downloading or corrupt)
    if (recordedMtime === mtime) return { type: 'seen' };
    if (!pending || pending.size !== size || pending.mtime !== mtime) {
        return { type: 'wait', pending: { size, mtime } };
    }
    if (isDuplicateCopy(hash, printedHashes, filePath, pathExists, recordedMtime)) return { type: 'duplicate' };
    return { type: 'print' };
}

function fileHash(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
}

export async function scanNewLabels() {
    if (scanBusy) return [];
    scanBusy = true;
    try {
        loadEnvLocal();
        fs.mkdirSync(inboxDir(), { recursive: true });
        const previous = readState();
        const firstRun = !previous;
        const state = previous || {};
        const printedHashes = state.__printedHashes && typeof state.__printedHashes === 'object'
            ? state.__printedHashes
            : {};
        state.__printedHashes = printedHashes;
        const files = watchedPdfs();
        const printedFiles = [];
        if (!watchFoldersAnnounced && !firstRun) {
            watchFoldersAnnounced = true;
            console.log(`[label] watching ${downloadsDir()} and ${inboxDir()} for shipping labels → "${labelPrinterName()}" (${files.length} PDF(s) there now; new or changed ones print)`);
        }
        for (const filePath of files) {
            let mtime = 0;
            let size = 0;
            try {
                const st = fs.statSync(filePath);
                mtime = st.mtimeMs;
                size = st.size;
            } catch { continue; }
            if (firstRun) {
                // On startup, skip files that already existed before we launched
                // (to avoid reprinting old labels on every restart).
                // BUT: files that arrived in the last 2 minutes are new arrivals —
                // stamp them as "waiting" so they get printed on the next poll.
                const ageMs = Date.now() - mtime;
                if (ageMs > 2 * 60 * 1000) {
                    state[filePath] = mtime; // Old file — skip it
                } else {
                    labelWaiting.set(filePath, { size, mtime }); // Recent — queue it
                    printAlerts.expect('label', path.basename(filePath), { expectedAt: mtime, detail: 'new label file' });
                }
                continue;
            }
            const pending = labelWaiting.get(filePath);
            const stable = pending && pending.size === size && pending.mtime === mtime;
            const hash = stable ? fileHash(filePath) : null;
            let retry = labelRetries.get(filePath);
            if (retry && (retry.mtime !== mtime || retry.size !== size)) {
                // File was replaced; start a fresh attempt.
                labelRetries.delete(filePath);
                retry = undefined;
            }
            const retryDecision = decideLabelRetry(retry, Date.now());
            if (retryDecision.type === 'wait') {
                continue; // backoff: leave the file un-marked so the 5s loop does not reprint yet
            }
            if (retryDecision.type === 'exhausted') {
                await printAlerts.fail('label', path.basename(filePath), retry.lastError, { detail: 'new label file' });
                state[filePath] = mtime;
                labelRetries.delete(filePath);
                continue;
            }
            const decision = decideLabelScan({
                recordedMtime: typeof state[filePath] === 'number' ? state[filePath] : undefined,
                size,
                mtime,
                pending,
                hash,
                printedHashes,
                filePath,
            });
            if (decision.type === 'wait') {
                logScanNoteOnce(`wait:${filePath}:${mtime}:${size}`, `[label] ${path.basename(filePath)}: new file seen, waiting for it to finish copying before printing`);
                labelWaiting.set(filePath, decision.pending);
                printAlerts.expect('label', path.basename(filePath), { detail: 'new label file' });
                continue;
            }
            labelWaiting.delete(filePath);
            if (decision.type === 'ignore') {
                logScanNoteOnce(`empty:${filePath}:${mtime}`, `[label] ${path.basename(filePath)}: file is empty (0 bytes), ignored until it has content`);
                continue;
            }
            if (decision.type === 'seen') {
                printAlerts.done('label', path.basename(filePath));
                labelRetries.delete(filePath);
                continue;
            }
            if (decision.type === 'duplicate') {
                const earlier = printedHashes[hash];
                console.log(`[label] ${path.basename(filePath)}: skipped, identical to a label already printed${earlier?.path ? ` from ${earlier.path}` : ''}. To print it again, remove the earlier copy and drop this file again, or run: npm run print-label -- "${filePath}"`);
                state[filePath] = mtime;
                printAlerts.done('label', path.basename(filePath)); // same PDF already printed
                labelRetries.delete(filePath);
                continue;
            }
            let result;
            try {
                result = await printShippingLabel({ file: filePath, force: false });
            } catch (err) {
                console.error(`[label] failed to print ${path.basename(filePath)}:`, err.message || err);
                if (isRetryableLabelError(err)) {
                    const next = recordLabelFailure(retry, Date.now(), err, { mtime, size });
                    const after = decideLabelRetry(next, Date.now());
                    if (after.type === 'exhausted') {
                        console.error(`[label] giving up on ${path.basename(filePath)} after ${next.attempts} attempt(s)`);
                        labelRetries.delete(filePath);
                        await printAlerts.fail('label', path.basename(filePath), err, { detail: 'new label file' });
                        state[filePath] = mtime;
                    } else {
                        labelRetries.set(filePath, next);
                        const waitSec = Math.round((after.delayMs || 0) / 1000);
                        console.error(`[label] will retry ${path.basename(filePath)} in ${waitSec}s (attempt ${next.attempts}/${LABEL_RETRY_MAX_ATTEMPTS})`);
                        printAlerts.expect('label', path.basename(filePath), { detail: 'new label file' });
                        printAlerts.note('label', path.basename(filePath), err);
                    }
                } else {
                    labelRetries.delete(filePath);
                    await printAlerts.fail('label', path.basename(filePath), err, { detail: 'new label file' });
                    state[filePath] = mtime; // Hard failure: mark seen so it does not loop
                }
                continue;
            }
            
            if (result.printed) {
                printedFiles.push(filePath);
                labelRetries.delete(filePath);
                printAlerts.done('label', path.basename(filePath));
                let doneMtime = mtime;
                try { doneMtime = fs.statSync(filePath).mtimeMs; } catch { /* keep the mtime we printed */ }
                state[filePath] = doneMtime;
                if (hash) printedHashes[hash] = { at: Date.now(), path: filePath };
                console.log(`[label] printed ${path.basename(filePath)} on "${result.printer}"`);
                // The agent matches the label to its order(s) once, then saves
                // the reprint copy (saveLabelCopy) and prints the slip.
            } else if (result.reason && /not a carrier/.test(result.reason)) {
                state[filePath] = mtime;
                printAlerts.done('label', path.basename(filePath)); // not a shipping label, nothing to print
            } else if (result.reason) {
                console.error(`[label] ${path.basename(filePath)}: ${result.reason}`);
                await printAlerts.fail('label', path.basename(filePath), result.reason, { detail: 'new label file' });
            }
        }
        // A label file that disappeared before it printed is no longer expected.
        const present = new Set(files.map((f) => path.basename(f)));
        for (const waitingPath of labelWaiting.keys()) {
            if (!present.has(path.basename(waitingPath))) {
                labelWaiting.delete(waitingPath);
                labelRetries.delete(waitingPath);
                printAlerts.done('label', path.basename(waitingPath));
            }
        }
        for (const retryPath of [...labelRetries.keys()]) {
            if (!present.has(path.basename(retryPath))) {
                labelRetries.delete(retryPath);
                printAlerts.done('label', path.basename(retryPath));
            }
        }
        writeState(state);
        if (firstRun) {
            console.log(`[label] watching ${downloadsDir()} and ${inboxDir()} for shipping labels → "${labelPrinterName()}" (${files.length} already there, left alone)`);
        }
        return printedFiles;
    } finally {
        scanBusy = false;
    }
}

function salesClient() {
    loadEnvLocal();
    return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
}

async function fetchSalesBy(client, select, column, keys) {
    const { data, error, status } = await client.from('ebay_sales').select(select).in(column, keys);
    if (error) throw supabaseLookupError(error, status);
    return data ?? [];
}

async function matchLabelToOrder(filePath) {
    // Do not skip already-printed sales here. A re-dropped label should still
    // resolve to its order so the agent can reprint the packing slip.
    const compact = `${path.basename(filePath)}\n${await pdfText(filePath)}`.replace(/\s+/g, '').toUpperCase();
    const client = salesClient();
    const select = 'order_number, tracking_number, printed_at, sale_date, ship_to_name, ship_to_street1, ship_to_zip, buyer';
    const rows = await loadLabelMatchRows({
        compact,
        byOrders: (keys) => fetchSalesBy(client, select, 'order_number', keys),
        byTrackings: (keys) => fetchSalesBy(client, select, 'tracking_number', keys),
        scan: async () => {
            const { data, error, status } = await client
                .from('ebay_sales')
                .select(select)
                .order('sale_date', { ascending: false })
                .limit(LABEL_SALES_SCAN_LIMIT);
            if (error) throw supabaseLookupError(error, status);
            return data ?? [];
        },
        // Row count, used only when a match came from a key the old lookup did not use.
        salesCount: async () => {
            const { count, error, status } = await client
                .from('ebay_sales')
                .select('order_number', { count: 'exact', head: true });
            if (error) throw supabaseLookupError(error, status);
            return count;
        },
    });
    return resolveLabelMatch(rows, compact);
}

function syncRecentOrders() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [
            '--conditions=react-server',
            '--import',
            'tsx',
            path.join(repoRoot, 'scripts', 'sync-recent-sales.mjs'),
        ], { cwd: repoRoot, env: process.env });
        let out = '';
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('eBay sync timed out'));
        }, 90000);
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.stderr.on('data', (chunk) => { out += chunk; });
        child.on('error', (err) => { clearTimeout(timer); reject(err); });
        child.on('exit', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(out.trim());
            else reject(new Error(out.trim() || `eBay sync exited ${code}`));
        });
    });
}

/** Which order(s) a printed label belongs to. See resolveLabelOrders. */
export async function ordersForLabel(filePath) {
    // A Cloudflare/Supabase gateway blip (HTML 5xx page) is retried a couple of
    // times before the slip is given up on and a Discord alert goes out.
    return retryTransient(() => resolveLabelOrders({
        match: () => matchLabelToOrder(filePath),
        refresh: async () => {
            const synced = await syncRecentOrders();
            console.log(`[label] ${synced}`);
        },
        log: console,
    }), { label: `order lookup for ${path.basename(filePath)}` });
}

/** Keep a copy of a printed label under each order number, for Sales-page label reprints. */
export function saveLabelCopy(filePath, orderNumbers) {
    const savedDir = path.join(repoRoot, 'labels', 'saved');
    for (const orderNumber of orderNumbers) {
        try {
            fs.mkdirSync(savedDir, { recursive: true });
            fs.copyFileSync(filePath, path.join(savedDir, `${orderNumber}.pdf`));
            console.log(`[label] saved label for order ${orderNumber}`);
            printAlerts.done('label', orderNumber);
        } catch (err) {
            // The label itself printed; only the reprint copy failed. Log only.
            console.error(`[label] failed to save label for reprinting:`, err.message || err);
        }
    }
}

async function trackingForOrder(orderNumber) {
    loadEnvLocal();
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await supabase
        .from('ebay_sales')
        .select('tracking_number')
        .eq('order_number', orderNumber)
        .not('tracking_number', 'is', null)
        .limit(1);
    if (error) throw new Error(error.message);
    return data?.[0]?.tracking_number || null;
}

async function main() {
    loadEnvLocal();
    const args = process.argv.slice(2).filter((arg) => arg !== '--');
    const dry = args.includes('pdf-only');
    const target = args.find((arg) => arg !== 'pdf-only');
    if (!target) {
        console.error('Usage: npm run print-label -- <pdf-path-or-order-number> [pdf-only]');
        process.exit(1);
    }
    const isFile = fs.existsSync(target) || target.toLowerCase().endsWith('.pdf');
    let tracking = null;
    let orderNumber = null;
    let file = null;
    if (isFile) file = path.resolve(target);
    else {
        orderNumber = target;
        tracking = await trackingForOrder(orderNumber);
    }
    const result = await printShippingLabel({ file, tracking, orderNumber, dry, force: Boolean(file) });
    if (result.reason) console.log(result.reason);
    if (result.printed) console.log(`Printed shipping label on "${result.printer}" (${path.basename(result.source)})`);
    if (!result.printed && !dry) process.exit(result.pdf ? 0 : 1);
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    main().catch((err) => {
        console.error(err.message || err);
        process.exit(1);
    });
}

