import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameValueListXml } from './specifics-xml';

test('single value renders exactly as the editor Save always did', () => {
    assert.equal(
        nameValueListXml({ name: 'Set', value: '2026 Topps' }),
        '<NameValueList><Name>Set</Name><Value>2026 Topps</Value></NameValueList>'
    );
});

test('multi-valued specific keeps every value', () => {
    assert.equal(
        nameValueListXml({ name: 'Features', value: 'Rookie', values: ['Rookie', 'Insert'] }),
        '<NameValueList><Name>Features</Name><Value>Rookie</Value><Value>Insert</Value></NameValueList>'
    );
});

test('escapes XML in names and values, and skips blank extra values', () => {
    assert.equal(
        nameValueListXml({ name: 'A&B', value: '<x>', values: ['<x>', ' ', 'it\'s'] }),
        '<NameValueList><Name>A&amp;B</Name><Value>&lt;x&gt;</Value><Value>it&apos;s</Value></NameValueList>'
    );
});
