import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EditableGridCell, SPECIFIC_CELL_MAX_WIDTH_CLASS, SPECIFIC_CELL_TRUNCATE_CLASS } from './editable-grid-cell';

const longValue = [
    "A'ja Wilson",
    'Angel Reese',
    'Arike Ogunbowale',
    'Breanna Stewart',
    'Caitlin Clark',
    'Cameron Brink',
    'Courtney Williams',
    'Dearica Hamby',
    'Jackie Young',
    'Jewell Loyd',
    'Kelsey Plum',
    'Napheesa Collier',
    'Sabrina Ionescu',
    'Satou Sabally',
    'Sophie Cunningham',
].join(', ');

const noop = () => {};

function decodeHtml(s: string): string {
    return s
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/gi, "'")
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

function titleOf(html: string): string {
    const m = html.match(/title="([^"]*)"/);
    assert.ok(m, 'expected a title attribute');
    return decodeHtml(m[1]);
}

function renderDisplay(value: string, extra: { truncate?: boolean } = {}) {
    return renderToStaticMarkup(
        <EditableGridCell
            value={value}
            edited={false}
            isEditing={false}
            truncate={extra.truncate}
            onStartEdit={noop}
            onCommit={noop}
            onCancel={noop}
        />
    );
}

test('a truncated specifics cell puts the full value in the tooltip and applies the truncate classes', () => {
    const html = renderDisplay(longValue, { truncate: true });
    assert.equal(titleOf(html), longValue);
    assert.equal(decodeHtml(html).includes(longValue), true);
    assert.equal(html.includes(SPECIFIC_CELL_TRUNCATE_CLASS.split(' ')[0]), true, 'includes the max-width class');
    assert.equal(/\btruncate\b/.test(html) || html.includes('text-ellipsis') || html.includes('text-overflow'), true, 'applies a truncate/ellipsis class');
    assert.equal(SPECIFIC_CELL_MAX_WIDTH_CLASS, 'max-w-[240px]');
    assert.equal(SPECIFIC_CELL_TRUNCATE_CLASS.includes('max-w-[240px]'), true);
    assert.equal(SPECIFIC_CELL_TRUNCATE_CLASS.includes('truncate'), true);
});

test('a title cell (truncate off) does not use the specifics truncate class, so wrapping can stay as it is', () => {
    const html = renderDisplay('A reasonably long listing title that should still wrap in the title column');
    assert.equal(html.includes(SPECIFIC_CELL_TRUNCATE_CLASS), false);
    assert.equal(/\btruncate\b/.test(html), false);
});

test('editing a truncated cell shows the full value in the input', () => {
    const html = renderToStaticMarkup(
        <EditableGridCell
            value={longValue}
            edited={false}
            isEditing={true}
            truncate={true}
            onStartEdit={noop}
            onCommit={noop}
            onCancel={noop}
        />
    );
    assert.equal(html.includes('<input'), true);
    assert.equal(decodeHtml(html).includes(longValue), true);
    // The display-only truncate class should not clip the editor.
    assert.equal(html.includes(SPECIFIC_CELL_TRUNCATE_CLASS), false);
});
