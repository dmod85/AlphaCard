import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ExamplesModal, { InfoButton } from './ExamplesModal';
import { EXAMPLE_TOPICS, examplesFor } from '../../../lib/pre-grade-examples';

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');

for (const t of EXAMPLE_TOPICS) {
    test(`render: ${t.id} examples modal is an accessible dialog with every example, cap badge and drawing`, () => {
        const html = renderToStaticMarkup(React.createElement(ExamplesModal, { topic: t.id, onClose: () => {} }));
        assert.match(html, /role="dialog"/);
        assert.match(html, /aria-modal="true"/);
        assert.match(html, /aria-labelledby="/);
        assert.ok(decode(html).includes(`${t.title}: PSA 10 vs not a 10`));
        for (const ex of examplesFor(t.id)) {
            assert.ok(html.includes(`data-testid="example-${ex.id}"`), `${ex.id} rendered`);
            assert.ok(decode(html).includes(ex.caption), `${ex.id} caption rendered`);
        }
        assert.ok((html.match(/<svg/g) ?? []).length >= examplesFor(t.id).length, 'one drawing per example');
        assert.match(html, /aria-label="Close examples"/);
        assert.ok(!/<img/.test(html), 'no photo when none is loaded');
    });
}

test('render: corner modal steps down 10 → 9 → 8 → 7 → 6 as the engine does', () => {
    const html = renderToStaticMarkup(React.createElement(ExamplesModal, { topic: 'corners', onClose: () => {} }));
    const badges = Array.from(html.matchAll(/>(PSA 10|PSA 10 · grace|Cap PSA \d+)</g)).map(m => m[1]);
    assert.deepEqual(badges, ['PSA 10', 'Cap PSA 9', 'Cap PSA 8', 'Cap PSA 7', 'Cap PSA 6']);
});

test('render: your-card crop appears next to examples only when the user loaded a photo', () => {
    const guides = { outer: { l: 150, r: 1050, t: 170, b: 1430 }, inner: { l: 200, r: 1000, t: 220, b: 1380 } };
    const html = renderToStaticMarkup(React.createElement(ExamplesModal, {
        topic: 'corners', onClose: () => {},
        yourPhotos: { front: { url: 'blob:front', W: 1200, H: 1600, guides }, back: null },
    }));
    const n = examplesFor('corners').length;
    assert.equal((html.match(/data-testid="your-card-crop"/g) ?? []).length, n);
    assert.ok(html.includes('src="blob:front"'));
});

test('render: (i) button has an accessible name and opens a dialog', () => {
    const html = renderToStaticMarkup(React.createElement(InfoButton, { topic: 'edges', onOpen: () => {} }));
    assert.match(html, /aria-haspopup="dialog"/);
    assert.ok(decode(html).includes('Edges: see PSA 10 vs not a 10 examples'));
});
