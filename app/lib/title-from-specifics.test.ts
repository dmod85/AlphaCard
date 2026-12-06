import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTitleFromSpecifics, resolveInsert } from './title-from-specifics';

const base = {
    set: '2026 Topps Chrome',
    player: 'Mike Trout',
    cardNumber: '91C-1',
    parallel: '',
    insert: '',
    team: 'Los Angeles Angels',
};

test('title uses Insert Set when only Insert Set is filled', () => {
    const title = buildTitleFromSpecifics({ ...base, insertSet: '1991 Topps Baseball' });
    assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 - 1991 Topps Baseball Los Angeles Angels');
});

test('title falls back to Insert when Insert Set is empty', () => {
    const title = buildTitleFromSpecifics({ ...base, insertSet: '', insert: 'Greatest Hits' });
    assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 - Greatest Hits Los Angeles Angels');
});

test('title falls back to Insert when Insert Set is blank or N/A', () => {
    for (const insertSet of ['   ', 'N/A', 'n/a']) {
        const title = buildTitleFromSpecifics({ ...base, insertSet, insert: 'Greatest Hits' });
        assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 - Greatest Hits Los Angeles Angels', insertSet);
    }
});

test('when both are filled and different, Insert Set wins', () => {
    const title = buildTitleFromSpecifics({ ...base, insertSet: 'My House', insert: 'Press Proof' });
    assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 - My House Los Angeles Angels');
});

test('Parallel/Variety is still placed before the insert name', () => {
    const title = buildTitleFromSpecifics({ ...base, parallel: 'Gold', insertSet: 'My House' });
    assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 - Gold My House Los Angeles Angels');
});

test('Insert Set of "Base" is dropped like Insert of "Base"', () => {
    const title = buildTitleFromSpecifics({ ...base, insertSet: '[Base]' });
    assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 Los Angeles Angels');
});

test('legacy callers that pass only insert behave as before', () => {
    const title = buildTitleFromSpecifics({ ...base, insert: 'Greatest Hits' });
    assert.equal(title, '2026 Topps Chrome - Mike Trout #91C-1 - Greatest Hits Los Angeles Angels');
});

test('resolveInsert: Insert Set, then Insert, else empty', () => {
    assert.equal(resolveInsert('A', 'B'), 'A');
    assert.equal(resolveInsert('', 'B'), 'B');
    assert.equal(resolveInsert(undefined, 'B'), 'B');
    assert.equal(resolveInsert(' N/A ', 'B'), 'B');
    assert.equal(resolveInsert('A', ''), 'A');
    assert.equal(resolveInsert('', ''), '');
    assert.equal(resolveInsert(undefined, undefined), '');
});
