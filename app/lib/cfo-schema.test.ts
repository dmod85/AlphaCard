import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  isMissingColumnError,
  isMissingRelationError,
  stripMissingColumns,
} from './cfo-schema';

const ROOT = process.cwd();

test('cfo-dashboard page removes the pending-migration banner and does not disable Add Expense on migrationNeeded', () => {
  const pageSrc = readFileSync(
    join(ROOT, 'app', '(dashboard)', 'cfo-dashboard', 'page.tsx'),
    'utf8'
  );
  assert.doesNotMatch(pageSrc, /Migration pending:/);
  assert.doesNotMatch(pageSrc, /disabled=\{savingSupply \|\| migrationNeeded\}/);
});

test('supabase/migrations/20261217_cfo_dashboard.sql exists and idempotently defines all CFO schema objects', () => {
  const migPath = join(ROOT, 'supabase', 'migrations', '20261217_cfo_dashboard.sql');
  assert.equal(existsSync(migPath), true, '20261217_cfo_dashboard.sql should be committed');
  const sql = readFileSync(migPath, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS\s+(public\.)?cfo_supplies/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS\s+(public\.)?cfo_pools/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS\s+cfo_acq_type/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS\s+cfo_description/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS\s+refund_amount/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS\s+cfo_notes/i);
});

test('stripMissingColumns preserves cfo_acq_type when only cfo_description is missing', () => {
  const row = {
    purchase_date: '2026-12-17',
    cost: 100,
    cfo_acq_type: 'Box Rip',
    cfo_description: 'Custom desc',
  };
  const next = stripMissingColumns(
    row,
    { code: 'PGRST204', message: "Could not find the 'cfo_description' column of 'card_purchases' in the schema cache" },
    ['cfo_acq_type', 'cfo_description']
  );
  assert.equal(next.cfo_acq_type, 'Box Rip');
  assert.equal('cfo_description' in next, false);
});

test('stripMissingColumns strips both candidates when the error does not name a specific column', () => {
  const row = {
    purchase_date: '2026-12-17',
    cost: 100,
    cfo_acq_type: 'Box Rip',
    cfo_description: 'Custom desc',
  };
  const next = stripMissingColumns(
    row,
    { code: '42703', message: 'undefined column' },
    ['cfo_acq_type', 'cfo_description']
  );
  assert.equal('cfo_acq_type' in next, false);
  assert.equal('cfo_description' in next, false);
  assert.equal(next.cost, 100);
});

test('isMissingRelationError matches Postgres 42P01 and PostgREST PGRST205 for target table', () => {
  assert.equal(
    isMissingRelationError({ code: '42P01', message: 'relation "public.cfo_pools" does not exist' }, 'cfo_pools'),
    true
  );
  assert.equal(
    isMissingRelationError({ code: 'PGRST205', message: "Could not find the table 'public.cfo_pools' in the schema cache" }, 'cfo_pools'),
    true
  );
  assert.equal(
    isMissingRelationError({ code: '23505', message: 'duplicate key value' }, 'cfo_pools'),
    false
  );
});

test('isMissingColumnError matches Postgres 42703 and PostgREST PGRST204 for target columns', () => {
  assert.equal(
    isMissingColumnError({ code: '42703', message: 'column ebay_sales.cfo_notes does not exist' }, ['refund_amount', 'cfo_notes']),
    true
  );
  assert.equal(
    isMissingColumnError({ code: 'PGRST204', message: "Could not find the 'cfo_notes' column of 'ebay_sales' in the schema cache" }, ['refund_amount', 'cfo_notes']),
    true
  );
  assert.equal(
    isMissingColumnError({ code: '23514', message: 'violates check constraint' }, ['refund_amount', 'cfo_notes']),
    false
  );
});
