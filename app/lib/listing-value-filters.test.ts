import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BLANK_FILTER_VALUE,
  VALUE_FILTER_COLS,
  applyValueFiltersToQuery,
  buildColumnOrClauses,
  buildValueFilterExpression,
  clearFilterColumn,
  collectDistinctValues,
  countSelectedValues,
  matchesValueFilters,
  mergeOptionLists,
  normalizeValueFilters,
  parseValueFilters,
  quotePostgrestValue,
  serializeValueFilters,
  specValuesFor,
  toggleFilterValue,
} from './listing-value-filters';
import type { EditorSpec } from './editor-specifics';

const prizmBulls: EditorSpec[] = [
  { name: 'Sport', value: 'Basketball' },
  { name: 'Team', value: 'Chicago Bulls' },
  { name: 'Set', value: 'Prizm' },
  { name: 'Insert Set', value: 'Fearless' },
];
const mosaicHeat: EditorSpec[] = [
  { name: 'Sport', value: 'Basketball' },
  { name: 'Team', value: 'Miami Heat' },
  { name: 'Set', value: 'Mosaic' },
];
const chromeMulti: EditorSpec[] = [
  { name: 'Sport', value: 'Football' },
  { name: 'Set', value: 'Chrome', values: ['Chrome', 'Topps Chrome'] },
];

const getter = (specs: EditorSpec[]) => (col: string) => specValuesFor(specs, col);

test('filter columns are exactly the seven grid columns Dusten asked for', () => {
  assert.deepEqual([...VALUE_FILTER_COLS], [
    'Sport', 'Player/Athlete', 'Team', 'Manufacturer', 'Set', 'Parallel/Variety', 'Insert Set',
  ]);
});

test('values within one column combine with OR', () => {
  const f = { Set: ['Prizm', 'Mosaic'] };
  assert.equal(matchesValueFilters(getter(prizmBulls), f), true);
  assert.equal(matchesValueFilters(getter(mosaicHeat), f), true);
  assert.equal(matchesValueFilters(getter(chromeMulti), f), false);
});

test('different columns combine with AND', () => {
  const f = { Set: ['Prizm', 'Mosaic'], Team: ['Miami Heat'] };
  assert.equal(matchesValueFilters(getter(prizmBulls), f), false);
  assert.equal(matchesValueFilters(getter(mosaicHeat), f), true);
});

test('no active filters matches everything; matching is trimmed and case-insensitive', () => {
  assert.equal(matchesValueFilters(getter(prizmBulls), {}), true);
  assert.equal(matchesValueFilters(getter(prizmBulls), { Set: [] }), true);
  assert.equal(matchesValueFilters(getter(prizmBulls), { Set: ['  prizm '] }), true);
});

test('multi-valued specifics match on any of their values', () => {
  assert.equal(matchesValueFilters(getter(chromeMulti), { Set: ['Topps Chrome'] }), true);
});

test('blank option matches listings without a value, and ORs with real values', () => {
  assert.equal(matchesValueFilters(getter(mosaicHeat), { 'Insert Set': [BLANK_FILTER_VALUE] }), true);
  assert.equal(matchesValueFilters(getter(prizmBulls), { 'Insert Set': [BLANK_FILTER_VALUE] }), false);
  assert.equal(matchesValueFilters(getter(prizmBulls), { 'Insert Set': [BLANK_FILTER_VALUE, 'Fearless'] }), true);
});

test('normalize drops unknown columns, blanks and duplicates, and sorts for a stable key', () => {
  const n = normalizeValueFilters({ Set: ['Prizm', ' Mosaic ', 'Prizm', ''], Bogus: ['x'], Team: [] });
  assert.deepEqual(n, { Set: ['Mosaic', 'Prizm'] });
  assert.equal(serializeValueFilters({ Set: ['Prizm', 'Mosaic'] }), serializeValueFilters({ Set: ['Mosaic', 'Prizm'] }));
  assert.deepEqual(parseValueFilters(serializeValueFilters({ Team: ['Miami Heat'] })), { Team: ['Miami Heat'] });
  assert.deepEqual(parseValueFilters('not json'), {});
  assert.deepEqual(parseValueFilters('["Set"]'), {});
});

test('toggle, per-column clear and counts', () => {
  let f = toggleFilterValue({}, 'Set', 'Prizm');
  f = toggleFilterValue(f, 'Set', 'Mosaic');
  f = toggleFilterValue(f, 'Team', 'Miami Heat');
  assert.equal(countSelectedValues(f), 3);
  f = toggleFilterValue(f, 'Set', 'Prizm');
  assert.deepEqual(f.Set, ['Mosaic']);
  f = clearFilterColumn(f, 'Set');
  assert.deepEqual(f, { Team: ['Miami Heat'] });
  f = toggleFilterValue(f, 'Team', 'Miami Heat');
  assert.deepEqual(f, {});
});

test('distinct values are collected per column, deduped and naturally sorted', () => {
  const opts = collectDistinctValues([
    { specifics: prizmBulls }, { specifics: mosaicHeat }, { specifics: chromeMulti }, { specifics: null },
  ]);
  assert.deepEqual(opts.Set, ['Chrome', 'Mosaic', 'Prizm', 'Topps Chrome']);
  assert.deepEqual(opts.Sport, ['Basketball', 'Football']);
  assert.deepEqual(opts['Insert Set'], ['Fearless']);
  assert.deepEqual(opts['Player/Athlete'], []);
  assert.deepEqual(mergeOptionLists(['b', 'a'], ['a', 'C']), ['a', 'b', 'C']);
});

test('PostgREST quoting escapes quotes and backslashes', () => {
  assert.equal(quotePostgrestValue('a"b\\c'), '"a\\"b\\\\c"');
});

test('one column builds a flat OR list of JSONB containment clauses', () => {
  const clauses = buildColumnOrClauses('Set', ['Prizm']);
  assert.deepEqual(clauses, [
    'specifics.cs."[{\\"name\\":\\"Set\\",\\"value\\":\\"Prizm\\"}]"',
    'specifics.cs."[{\\"name\\":\\"Set\\",\\"values\\":[\\"Prizm\\"]}]"',
  ]);
  assert.equal(buildValueFilterExpression({ Set: ['Prizm'] }), clauses.join(','));
  assert.deepEqual(buildColumnOrClauses('Insert Set', [BLANK_FILTER_VALUE]), [
    'specifics.not.cs."[{\\"name\\":\\"Insert Set\\"}]"',
  ]);
});

test('several columns nest as and(or(...),or(...)) so columns AND and values OR', () => {
  const expr = buildValueFilterExpression({ Team: ['Miami Heat'], Set: ['Prizm', 'Mosaic'] })!;
  // Column order follows VALUE_FILTER_COLS (Team before Set), values are sorted.
  const team = buildColumnOrClauses('Team', ['Miami Heat']).join(',');
  const set = buildColumnOrClauses('Set', ['Mosaic', 'Prizm']).join(',');
  assert.equal(expr, `and(or(${team}),or(${set}))`);
  assert.equal(buildValueFilterExpression({}), null);
});

test('applyValueFiltersToQuery calls .or() once with the expression, or not at all', () => {
  const calls: string[] = [];
  const q = { or(f: string) { calls.push(f); return q; } };
  applyValueFiltersToQuery(q, {});
  assert.equal(calls.length, 0);
  applyValueFiltersToQuery(q, { Set: ['Prizm'], Sport: ['Basketball'] });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith('and(or(specifics.cs.'));
});
