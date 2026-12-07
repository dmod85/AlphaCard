import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LISTING_EDITOR_PRIORITY_COLS } from './listing-editor-columns';

test('Insert Set sits immediately after Parallel/Variety and Insert stays in the grid', () => {
    const cols = [...LISTING_EDITOR_PRIORITY_COLS];
    const parallel = cols.indexOf('Parallel/Variety');
    const insertSet = cols.indexOf('Insert Set');
    const insert = cols.indexOf('Insert');
    assert.ok(parallel >= 0, 'Parallel/Variety is a priority column');
    assert.equal(insertSet, parallel + 1, 'Insert Set should sit immediately next to Parallel/Variety');
    assert.ok(insert >= 0, 'Insert column is kept');
    assert.ok(insert !== insertSet);
});
