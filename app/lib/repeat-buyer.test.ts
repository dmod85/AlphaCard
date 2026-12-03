import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    addressKey,
    countRepeatBuyerOrders,
    fetchRepeatBuyerInfo,
    normalizeBuyerId,
    normalizeText,
    normalizeZip,
    repeatBuyerLabel,
    REPEAT_BUYER_COLUMNS,
    REPEAT_BUYER_ROW_LIMIT,
    type RepeatBuyerRow,
} from './repeat-buyer';

function r(o: Partial<RepeatBuyerRow> = {}): RepeatBuyerRow {
    return {
        order_number: '01-00001-00001',
        sale_date: '2026-11-20T12:00:00Z',
        buyer: 'sample_buyer',
        ship_to_name: 'Pat Sample',
        ship_to_street1: '12 Example St.',
        ship_to_zip: '46201-1234',
        exclude_from_stats: false,
        ...o,
    };
}

test('normalizers', () => {
    assert.equal(normalizeBuyerId('  Sample_Buyer '), 'sample_buyer');
    assert.equal(normalizeBuyerId(null), '');
    assert.equal(normalizeText('  12  Example St., Apt #4 '), '12 example st apt 4');
    assert.equal(normalizeZip('46201-1234'), '46201');
    assert.equal(normalizeZip('462'), '462');
    assert.equal(addressKey(r()), 'pat sample|12 example st|46201');
    assert.equal(addressKey(r({ ship_to_zip: null })), '');
    assert.equal(addressKey(r({ ship_to_name: ' ' })), '');
});

test('first-time buyer counts 1 (only the current order)', () => {
    const cur = r({ order_number: 'A' });
    const info = countRepeatBuyerOrders(cur, [cur, r({ order_number: 'X', buyer: 'someone_else' })]);
    assert.deepEqual(info, { orderCount: 1, matchedBy: 'buyer' });
});

test('counts distinct prior orders, not line items, and includes the current order', () => {
    const cur = r({ order_number: 'C', sale_date: '2026-11-30T00:00:00Z' });
    const rows = [
        cur,
        r({ order_number: 'A', sale_date: '2026-10-01T00:00:00Z' }),
        r({ order_number: 'A', sale_date: '2026-10-01T00:00:00Z' }), // 2nd line item
        r({ order_number: 'B', sale_date: '2026-11-01T00:00:00Z', buyer: 'SAMPLE_BUYER' }),
    ];
    assert.equal(countRepeatBuyerOrders(cur, rows)?.orderCount, 3);
});

test('ignores later orders so reprinting an old order does not claim them', () => {
    const cur = r({ order_number: 'A', sale_date: '2026-10-01T00:00:00Z' });
    const rows = [cur, r({ order_number: 'B', sale_date: '2026-11-01T00:00:00Z' })];
    assert.equal(countRepeatBuyerOrders(cur, rows)?.orderCount, 1);
});

test('same timestamp is not "prior"; missing dates are treated as prior', () => {
    const cur = r({ order_number: 'B' });
    assert.equal(countRepeatBuyerOrders(cur, [r({ order_number: 'A' })])?.orderCount, 1);
    assert.equal(countRepeatBuyerOrders(cur, [r({ order_number: 'A', sale_date: null })])?.orderCount, 2);
    const noDate = r({ order_number: 'B', sale_date: null });
    assert.equal(countRepeatBuyerOrders(noDate, [r({ order_number: 'A' })])?.orderCount, 2);
});

test('skips orders excluded from stats', () => {
    const cur = r({ order_number: 'C', sale_date: '2026-11-30T00:00:00Z' });
    const rows = [
        r({ order_number: 'A', sale_date: '2026-10-01T00:00:00Z', exclude_from_stats: true }),
        r({ order_number: 'B', sale_date: '2026-11-01T00:00:00Z' }),
    ];
    assert.equal(countRepeatBuyerOrders(cur, rows)?.orderCount, 2);
});

test('falls back to ship-to name + street + zip when there is no username', () => {
    const cur = r({ order_number: 'C', buyer: null, sale_date: '2026-11-30T00:00:00Z' });
    const rows = [
        r({ order_number: 'A', buyer: null, sale_date: '2026-10-01T00:00:00Z', ship_to_zip: '46201' }),
        r({ order_number: 'B', buyer: 'x', sale_date: '2026-10-02T00:00:00Z', ship_to_name: 'pat  SAMPLE' }),
        r({ order_number: 'D', buyer: null, sale_date: '2026-10-03T00:00:00Z', ship_to_street1: '99 Other Rd' }),
        r({ order_number: 'E', buyer: null, sale_date: '2026-10-03T00:00:00Z', ship_to_zip: '90210' }),
    ];
    const info = countRepeatBuyerOrders(cur, rows);
    assert.deepEqual(info, { orderCount: 3, matchedBy: 'address' });
});

test('returns null when the buyer cannot be identified', () => {
    const cur = r({ buyer: null, ship_to_street1: null });
    assert.equal(countRepeatBuyerOrders(cur, [r({ order_number: 'Z' })]), null);
});

test('username match ignores a buyer with a different username at the same address', () => {
    const cur = r({ order_number: 'C', sale_date: '2026-11-30T00:00:00Z' });
    const rows = [r({ order_number: 'A', buyer: 'roommate', sale_date: '2026-10-01T00:00:00Z' })];
    assert.equal(countRepeatBuyerOrders(cur, rows)?.orderCount, 1);
});

function fakeClient(results: Array<{ data: RepeatBuyerRow[] | null; error: any }>) {
    const calls: Array<{ columns: string; column: string; value: string; limit: number }> = [];
    const client = {
        from: (_t: 'ebay_sales') => ({
            select: (columns: string) => ({
                eq: (column: string, value: string) => ({
                    limit: async (limit: number) => {
                        calls.push({ columns, column, value, limit });
                        return results.shift() ?? { data: [], error: null };
                    },
                }),
            }),
        }),
    };
    return { client, calls };
}

test('fetch: one filtered query by buyer, bounded, selecting only needed columns', async () => {
    const cur = r({ order_number: 'C', sale_date: '2026-11-30T00:00:00Z' });
    const { client, calls } = fakeClient([
        { data: [cur, r({ order_number: 'A', sale_date: '2026-10-01T00:00:00Z' })], error: null },
    ]);
    const info = await fetchRepeatBuyerInfo(client, cur);
    assert.equal(info?.orderCount, 2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].column, 'buyer');
    assert.equal(calls[0].value, 'sample_buyer');
    assert.equal(calls[0].limit, REPEAT_BUYER_ROW_LIMIT);
    assert.equal(calls[0].columns, REPEAT_BUYER_COLUMNS);
    assert.ok(!calls[0].columns.includes('*'));
});

test('fetch: no username queries by ship-to name', async () => {
    const cur = r({ buyer: null });
    const { client, calls } = fakeClient([{ data: [cur], error: null }]);
    await fetchRepeatBuyerInfo(client, cur);
    assert.equal(calls[0].column, 'ship_to_name');
    assert.equal(calls[0].value, 'Pat Sample');
});

test('fetch: retries once without exclude_from_stats when that column is missing', async () => {
    const cur = r({ order_number: 'C', sale_date: '2026-11-30T00:00:00Z' });
    const { client, calls } = fakeClient([
        { data: null, error: { code: '42703', message: 'column ebay_sales.exclude_from_stats does not exist' } },
        { data: [r({ order_number: 'A', sale_date: '2026-10-01T00:00:00Z' })], error: null },
    ]);
    const info = await fetchRepeatBuyerInfo(client, cur);
    assert.equal(info?.orderCount, 2);
    assert.equal(calls.length, 2);
    assert.ok(!calls[1].columns.includes('exclude_from_stats'));
});

test('fetch: errors never throw, they just skip the badge', async () => {
    const cur = r();
    const { client } = fakeClient([{ data: null, error: { message: 'boom' } }]);
    assert.equal(await fetchRepeatBuyerInfo(client, cur), null);
    const throwing = { from: () => { throw new Error('down'); } } as any;
    assert.equal(await fetchRepeatBuyerInfo(throwing, cur), null);
    assert.equal(await fetchRepeatBuyerInfo(fakeClient([]).client, r({ buyer: null, ship_to_name: null })), null);
});

test('label copy', () => {
    assert.deepEqual(repeatBuyerLabel(3), { badge: 'REPEAT BUYER', detail: '(3 orders)' });
});
