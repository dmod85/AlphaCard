import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameValueListXml } from './specifics-xml';
import {
    buildEditorSaveSpecifics,
    getSpecificValue,
    needsSpecificsRefresh,
    parseItemSpecificsXml,
    SPECIFICS_REFRESH_TTL_MS,
    type EditorSpec,
} from './editor-specifics';

const MULTI_VALUE_GETITEM = `<?xml version="1.0" encoding="utf-8"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Ack>Success</Ack>
  <Item>
    <ItemID>237000000001</ItemID>
    <Title>2024 Prizm Cameron Brink RC</Title>
    <ItemSpecifics>
      <NameValueList><Name>Set</Name><Value>2024 Panini Prizm WNBA</Value></NameValueList>
      <NameValueList><Name>Features</Name><Value>Rookie</Value><Value>Insert</Value></NameValueList>
      <NameValueList><Name>Team</Name><Value>LA Sparks</Value></NameValueList>
    </ItemSpecifics>
  </Item>
</GetItemResponse>`;

function featuresXml(spec: EditorSpec): string {
    return nameValueListXml(spec);
}

test('a listing not refreshed in the last hour is stale; a fresh one is not', () => {
    const now = Date.parse('2026-12-06T19:00:00-05:00');
    assert.equal(needsSpecificsRefresh(null, now), true);
    assert.equal(needsSpecificsRefresh(undefined, now), true);
    assert.equal(
        needsSpecificsRefresh(new Date(now - SPECIFICS_REFRESH_TTL_MS - 1).toISOString(), now),
        true
    );
    assert.equal(
        needsSpecificsRefresh(new Date(now - SPECIFICS_REFRESH_TTL_MS + 1000).toISOString(), now),
        false
    );
});

test('re-read of a stale listing keeps every value of a multi-valued specific', () => {
    const specs = parseItemSpecificsXml(MULTI_VALUE_GETITEM);
    const features = specs.find((s) => s.name === 'Features');
    assert.ok(features, 'Features should be present');
    assert.deepEqual(features.values, ['Rookie', 'Insert']);
    assert.equal(features.value, 'Rookie');
    assert.equal(getSpecificValue(specs, 'Features'), 'Rookie, Insert');
});

test('editor Save of a re-read multi-valued specific sends every value to ReviseItem', () => {
    const now = Date.parse('2026-12-06T19:00:00-05:00');
    const staleAt = new Date(now - SPECIFICS_REFRESH_TTL_MS - 60_000).toISOString();
    assert.equal(needsSpecificsRefresh(staleAt, now), true);

    const base = parseItemSpecificsXml(MULTI_VALUE_GETITEM);
    // User only changed Team; Features must still go out with both values.
    const payload = buildEditorSaveSpecifics(base, { Team: 'Seattle Storm' });
    const features = payload.find((s) => s.name === 'Features');
    const team = payload.find((s) => s.name === 'Team');
    const set = payload.find((s) => s.name === 'Set');

    assert.ok(features);
    assert.deepEqual(features.values, ['Rookie', 'Insert']);
    assert.equal(
        featuresXml(features),
        '<NameValueList><Name>Features</Name><Value>Rookie</Value><Value>Insert</Value></NameValueList>'
    );
    assert.equal(team?.value, 'Seattle Storm');
    assert.equal(team?.values, undefined);
    assert.equal(set?.value, '2024 Panini Prizm WNBA');
    assert.equal(set?.values, undefined);
    assert.equal(
        featuresXml(set!),
        '<NameValueList><Name>Set</Name><Value>2024 Panini Prizm WNBA</Value></NameValueList>'
    );
});

test('cache shape with a values list is passed through on Save, even if the user did not edit it', () => {
    const base: EditorSpec[] = [
        { name: 'Set', value: '2026 Topps' },
        { name: 'Features', value: 'Rookie', values: ['Rookie', 'Insert'] },
    ];
    const payload = buildEditorSaveSpecifics(base, { Set: '2026 Topps Chrome' });
    const features = payload.find((s) => s.name === 'Features');
    assert.deepEqual(features?.values, ['Rookie', 'Insert']);
    assert.equal(
        featuresXml(features!),
        '<NameValueList><Name>Features</Name><Value>Rookie</Value><Value>Insert</Value></NameValueList>'
    );
    assert.equal(payload.find((s) => s.name === 'Set')?.value, '2026 Topps Chrome');
});

test('repeated names in the cache are saved as one multi-valued specific', () => {
    const base: EditorSpec[] = [
        { name: 'Features', value: 'Rookie' },
        { name: 'Features', value: 'Insert' },
        { name: 'Set', value: '2026 Topps' },
    ];
    const payload = buildEditorSaveSpecifics(base, {});
    const features = payload.filter((s) => s.name === 'Features');
    assert.equal(features.length, 1);
    assert.deepEqual(features[0].values, ['Rookie', 'Insert']);
    assert.equal(
        featuresXml(features[0]),
        '<NameValueList><Name>Features</Name><Value>Rookie</Value><Value>Insert</Value></NameValueList>'
    );
});

test('single-value specifics stay a single Value on parse and Save', () => {
    const xml = `<ItemSpecifics>
      <NameValueList><Name>Set</Name><Value>2026 Topps</Value></NameValueList>
      <NameValueList><Name>Player/Athlete</Name><Value>Caitlin Clark</Value></NameValueList>
    </ItemSpecifics>`;
    const parsed = parseItemSpecificsXml(xml);
    assert.equal(parsed.find((s) => s.name === 'Set')?.values, undefined);
    assert.equal(parsed.find((s) => s.name === 'Player/Athlete')?.value, 'Caitlin Clark');

    const payload = buildEditorSaveSpecifics(parsed, { 'Card Number': '123' });
    const set = payload.find((s) => s.name === 'Set')!;
    const player = payload.find((s) => s.name === 'Player/Athlete')!;
    const number = payload.find((s) => s.name === 'Card Number')!;
    assert.equal(set.values, undefined);
    assert.equal(player.values, undefined);
    assert.equal(number.values, undefined);
    assert.equal(
        featuresXml(set),
        '<NameValueList><Name>Set</Name><Value>2026 Topps</Value></NameValueList>'
    );
    assert.equal(
        featuresXml(player),
        '<NameValueList><Name>Player/Athlete</Name><Value>Caitlin Clark</Value></NameValueList>'
    );
    assert.equal(number.value, '123');
});

test('display and an edit of a multi-valued field keep every value', () => {
    const base: EditorSpec[] = [
        { name: 'Features', value: 'Rookie', values: ['Rookie', 'Insert'] },
        { name: 'Set', value: '2026 Topps' },
    ];
    assert.equal(getSpecificValue(base, 'Features'), 'Rookie, Insert');

    const edited = buildEditorSaveSpecifics(base, { Features: 'Rookie, Insert, Autograph' });
    const features = edited.find((s) => s.name === 'Features')!;
    assert.deepEqual(features.values, ['Rookie', 'Insert', 'Autograph']);
    assert.equal(
        featuresXml(features),
        '<NameValueList><Name>Features</Name><Value>Rookie</Value><Value>Insert</Value><Value>Autograph</Value></NameValueList>'
    );
    assert.equal(edited.find((s) => s.name === 'Set')?.value, '2026 Topps');
});

test('title and description edits are not turned into item specifics', () => {
    const payload = buildEditorSaveSpecifics(
        [{ name: 'Set', value: '2026 Topps' }],
        { __title__: 'New Title', __description__: '<p>Hi</p>', Set: '2026 Chrome' }
    );
    assert.deepEqual(
        payload.map((s) => s.name).sort(),
        ['Set']
    );
    assert.equal(payload[0].value, '2026 Chrome');
});
