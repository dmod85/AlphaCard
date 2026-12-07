import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { resolveStoreBranding } from '../app/lib/slip-store-defaults.mjs';
import { describeSlipPdf, formatSlipPdfInfo } from './slip-pdf-info.mjs';

// Print one packing slip for an order already stored in ebay_sales.
// Does not wait for an eBay webhook, and ignores printed_at, so it can
// reprint an old order on the local printer.
//
//   npm run print-order -- 14-15198-21993
//   npm run print-order -- 14-15198-21993 print
//   npm run print-order -- 02-15542-27495 16-15515-39613 print slip
//
// Two or more order numbers print ONE combined slip (one package, one label)
// listing every order and its items, and mark every order printed.
//
// With no extra word, this only writes the PDF. Add the word "print"
// to send that one order to the printer in .env.local.
// Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_KEY, PRINTER_NAME,
// SUMATRA_PATH, STORE_NAME, and STORE_URL from .env.local. STORE_NAME and STORE_URL are optional; they default to GaleForce Cards and the public eBay store URL.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.PRINT_SLIP_LOADER !== '1') {
    const child = spawn(
        process.execPath,
        ['--conditions=react-server', '--import', 'tsx', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
        {
            cwd: repoRoot,
            stdio: 'inherit',
            env: { ...process.env, PRINT_SLIP_LOADER: '1' },
        }
    );
    child.on('exit', (code) => process.exit(code ?? 1));
} else {
    process.chdir(repoRoot);
    await main();
}

function loadEnvLocal() {
    const envPath = path.join(repoRoot, '.env.local');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
        if (m && !process.env[m[1]]) {
            process.env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
        }
    }
}

function num(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function printPdf(sumatraPath, printerName, filePath) {
    return new Promise((resolve, reject) => {
        if (process.platform === 'win32') {
            execFile(
                sumatraPath,
                ['-print-to', printerName, '-print-settings', 'noscale,landscape,paper=letter', '-silent', '-exit-when-done', filePath],
                { timeout: 60000 },
                (err, _stdout, stderr) => {
                    if (err) reject(new Error(stderr || err.message));
                    else resolve();
                }
            );
        } else {
            execFile(
                'lp',
                ['-d', printerName, '-o', 'media=Letter', '-o', 'fit-to-page', '-o', 'InputSlot=Rear', '-o', 'orientation-requested=3', filePath],
                { timeout: 60000 },
                (err, stdout, stderr) => {
                    if (err) reject(new Error(stderr || err.message));
                    else {
                        console.log(`[print-agent] lp ${printerName}: ${String(stdout).trim() || 'sent'}`);
                        resolve();
                    }
                }
            );
        }
    });
}

async function main() {
    loadEnvLocal();
    const args = process.argv.slice(2);
    const shouldPrint = args.includes('print');
    const slipOnly = args.includes('slip');
    const orderNumbers = [...new Set(args.filter((arg) => arg !== 'print' && arg !== 'slip' && !arg.startsWith('--')))];
    const orderNumber = orderNumbers[0];
    if (!orderNumber) {
        console.error('Usage: npm run print-order -- <order-number> [more order numbers for a combined slip] [print]');
        console.error('Writes the PDF. Add the word print to send that one order to the printer in .env.local.');
        process.exit(1);
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY;
    const printerName = process.env.PRINTER_NAME;
    const sumatraPath = process.env.SUMATRA_PATH;
    
    const requiredEnvVars = {
        NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
        SUPABASE_SERVICE_KEY: supabaseKey,
        PRINTER_NAME: printerName,
    };
    if (process.platform === 'win32') {
        requiredEnvVars.SUMATRA_PATH = sumatraPath;
    }

    for (const [name, value] of Object.entries(requiredEnvVars)) {
        if (!value) {
            console.error(`Missing ${name} in .env.local`);
            process.exit(1);
        }
    }
    if (process.platform === 'win32' && shouldPrint && !fs.existsSync(sumatraPath)) {
        console.error(`SumatraPDF not found at ${sumatraPath}`);
        process.exit(1);
    }

    const supabase = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const combined = orderNumbers.length > 1;
    const { data: rows, error } = combined
        ? await supabase.from('ebay_sales').select('*').in('order_number', orderNumbers)
        : await supabase.from('ebay_sales').select('*').eq('order_number', orderNumber);
    if (error) {
        console.error(error.message);
        process.exit(1);
    }
    for (const wanted of orderNumbers) {
        if (!rows?.some((row) => row.order_number === wanted)) {
            console.error(`No sales found for order ${wanted}`);
            process.exit(1);
        }
    }

    const first = rows[0];
    const { generatePackingSlipPdf } = await import('../app/lib/packing-slip.ts');
    const { fetchRepeatBuyerInfo } = await import('../app/lib/repeat-buyer.ts');
    let pdfBytes;
    if (combined) {
        const { buildCombinedSlipOrder, repeatLookupRow } = await import('../app/lib/combined-slip.ts');
        const slip = buildCombinedSlipOrder(rows, { storeName: process.env.STORE_NAME, storeUrl: process.env.STORE_URL });
        // The newest order's lookup counts the other orders in this shipment as prior orders.
        const repeat = await fetchRepeatBuyerInfo(supabase, repeatLookupRow(rows));
        slip.repeatBuyerOrders = repeat && repeat.orderCount >= 2 ? repeat.orderCount : null;
        pdfBytes = await generatePackingSlipPdf(slip);
    } else {
    const repeat = await fetchRepeatBuyerInfo(supabase, first);
    pdfBytes = await generatePackingSlipPdf({
        repeatBuyerOrders: repeat && repeat.orderCount >= 2 ? repeat.orderCount : null,
        orderNumber: first.order_number,
        salesRecordNumber: first.sales_record_number,
        saleDate: first.sale_date,
        buyer: first.buyer,
        shipTo: {
            name: first.ship_to_name,
            street1: first.ship_to_street1,
            street2: first.ship_to_street2,
            city: first.ship_to_city,
            state: first.ship_to_state,
            zip: first.ship_to_zip,
            country: first.ship_to_country,
        },
        shippingService: first.shipping_service,
        subtotal: num(first.order_subtotal),
        shippingCost: num(first.order_shipping_cost),
        tax: num(first.order_tax),
        total: num(first.order_total),
        items: rows.map((row) => ({
            title: row.item_title,
            sku: row.sku,
            ebayItemId: row.ebay_item_id,
            quantity: num(row.quantity_sold) ?? 1,
            soldFor: num(row.sold_for) ?? 0,
            pictureUrl: row.picture_url,
        })),
        ...resolveStoreBranding({ storeName: process.env.STORE_NAME, storeUrl: process.env.STORE_URL }),
    });
    }

    const label = orderNumbers.join(' + ');
    console.log(formatSlipPdfInfo(label, 'generated here', Buffer.from(pdfBytes), await describeSlipPdf(pdfBytes)));
    const safeName = orderNumbers.join('_').replace(/[^a-z0-9_-]/gi, '_');
    const pdfPath = path.join(os.tmpdir(), `packing-slip-${safeName}-${process.pid}.pdf`);
    fs.writeFileSync(pdfPath, Buffer.from(pdfBytes));
    console.log(
        `${combined ? 'Combined orders' : 'Order'} ${label}: ${rows.length} item(s), ship-to ${first.ship_to_name ? 'present' : 'missing'}, ${pdfBytes.length} bytes`
    );

    if (!shouldPrint) {
        console.log(`PDF only. Not sent to the printer. Written to ${pdfPath}`);
        return;
    }

    console.log(`Printing order ${label} on "${printerName}"...`);
    await printPdf(sumatraPath, printerName, pdfPath);

    // Each order keeps its own stored copy, so a later reprint of any of them
    // shows the same (combined) slip. Every order is marked printed.
    const printedAt = new Date().toISOString();
    for (const each of orderNumbers) {
        const storagePath = `${each}.pdf`;
        const { error: uploadErr } = await supabase.storage
            .from('packing-slips')
            .upload(storagePath, fs.readFileSync(pdfPath), { contentType: 'application/pdf', upsert: true });
        if (uploadErr) {
            console.error(`Printed, but saving the slip for ${each} failed: ${uploadErr.message}`);
            continue;
        }
        const { data: publicUrlData } = supabase.storage.from('packing-slips').getPublicUrl(storagePath);
        await supabase
            .from('ebay_sales')
            .update({
                packing_slip_url: publicUrlData.publicUrl,
                packing_slip_generated_at: printedAt,
                printed_at: printedAt,
            })
            .eq('order_number', each);
    }

    fs.unlinkSync(pdfPath);
    console.log(`Printed packing slip for ${label} on "${printerName}"`);

    if (!slipOnly) {
        const { printShippingLabel } = await import('./label-print.mjs');
        const label = await printShippingLabel({
            tracking: first.tracking_number,
            orderNumber,
        });
        if (label.printed) console.log(`Printed shipping label on "${label.printer}"`);
        else console.log(label.reason);
    }
}
