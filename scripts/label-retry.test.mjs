import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LABEL_RETRY_INITIAL_MS,
  LABEL_RETRY_MAX_ATTEMPTS,
  LABEL_RETRY_MAX_DELAY_MS,
  LABEL_RETRY_MAX_TOTAL_MS,
  decideLabelRetry,
  isRetryableLabelError,
  recordLabelFailure,
  retryDelayMs,
} from './label-retry.mjs';

const NOW = 1_800_000_000_000;

const BT_TIMEOUT = `BT send failed (exit 1): BT connect attempt 1/4 failed: timed out
BT connect attempt 2/4 failed: timed out
BT connect attempt 3/4 failed: [Errno 16] Device or resource busy
BT connect attempt 4/4 failed: timed out
BT send error: timed out`;

test('isRetryableLabelError accepts BT timeouts and Errno 16 busy', () => {
  assert.equal(isRetryableLabelError(new Error(BT_TIMEOUT)), true);
  assert.equal(isRetryableLabelError('BT send failed (exit 1): BT send error: timed out'), true);
  assert.equal(isRetryableLabelError('BT connect attempt 3/4 failed: [Errno 16] Device or resource busy'), true);
  assert.equal(isRetryableLabelError(new Error('[Errno 16] Device or resource busy')), true);
  assert.equal(isRetryableLabelError('bluetooth socket: timed out'), true);
});

test('isRetryableLabelError accepts BT "Host is down" (Errno 112), alone and after connect-attempt lines', () => {
  const finalOnly = 'BT send failed (exit 1): BT send error: [Errno 112] Host is down';
  const afterAttempts = `BT send failed (exit 1): BT connect attempt 1/4 failed: [Errno 112] Host is down
BT connect attempt 2/4 failed: [Errno 112] Host is down
BT connect attempt 3/4 failed: [Errno 112] Host is down
BT connect attempt 4/4 failed: [Errno 112] Host is down
BT send error: [Errno 112] Host is down`;
  assert.equal(isRetryableLabelError(new Error(finalOnly)), true);
  assert.equal(isRetryableLabelError(afterAttempts), true);
  assert.equal(isRetryableLabelError('BT send failed (exit 1): BT send error: [Errno 112]'), true);
  assert.equal(isRetryableLabelError('bluetooth socket: host is down'), true);
  // Same rule as EHOSTDOWN: needs BT/bluetooth in the text.
  assert.equal(isRetryableLabelError('Host is down'), false);
});

test('isRetryableLabelError rejects hard print errors and empty values', () => {
  assert.equal(isRetryableLabelError('SumatraPDF not found at (SUMATRA_PATH unset)'), false);
  assert.equal(isRetryableLabelError('Ghostscript failed to generate PBM'), false);
  assert.equal(isRetryableLabelError('No shipping-label PDF found for this order.'), false);
  assert.equal(isRetryableLabelError('not a carrier shipping label'), false);
  assert.equal(isRetryableLabelError(''), false);
  assert.equal(isRetryableLabelError(undefined), false);
  assert.equal(isRetryableLabelError(null), false);
});

test('retryDelayMs is 45s, then doubles, then caps at 4 min', () => {
  assert.equal(LABEL_RETRY_INITIAL_MS, 45_000);
  assert.equal(LABEL_RETRY_MAX_DELAY_MS, 4 * 60_000);
  assert.equal(retryDelayMs(1), 45_000);
  assert.equal(retryDelayMs(2), 90_000);
  assert.equal(retryDelayMs(3), 180_000);
  assert.equal(retryDelayMs(4), 4 * 60_000);
  assert.equal(retryDelayMs(8), 4 * 60_000);
  assert.equal(retryDelayMs(0), 45_000);
});

test('no retry state means print immediately (first attempt)', () => {
  assert.deepEqual(decideLabelRetry(undefined, NOW), { type: 'print' });
  assert.deepEqual(decideLabelRetry({ attempts: 0 }, NOW), { type: 'print' });
});

test('after a failure, wait the backoff, then retry, and do not mark exhausted yet', () => {
  const failed = recordLabelFailure(undefined, NOW, new Error(BT_TIMEOUT));
  assert.equal(failed.attempts, 1);
  assert.equal(failed.firstFailedAt, NOW);
  const waiting = decideLabelRetry(failed, NOW + 45_000 - 1);
  assert.equal(waiting.type, 'wait');
  assert.equal(waiting.delayMs, 1);
  assert.equal(decideLabelRetry(failed, NOW + 45_000).type, 'retry');
});

test('backoff increases after each failure', () => {
  let state = recordLabelFailure(undefined, NOW, 'timed out');
  state = recordLabelFailure(state, NOW + 45_000, 'timed out');
  assert.equal(state.attempts, 2);
  assert.equal(decideLabelRetry(state, NOW + 45_000 + 90_000 - 1).type, 'wait');
  assert.equal(decideLabelRetry(state, NOW + 45_000 + 90_000).type, 'retry');
});

test('exhausted after max failed attempts, even if the clock would allow another wait', () => {
  assert.equal(LABEL_RETRY_MAX_ATTEMPTS, 5);
  let state;
  let t = NOW;
  for (let i = 0; i < LABEL_RETRY_MAX_ATTEMPTS; i++) {
    state = recordLabelFailure(state, t, 'BT send failed: timed out');
    t += retryDelayMs(state.attempts);
  }
  const decision = decideLabelRetry(state, t);
  assert.equal(decision.type, 'exhausted');
  assert.equal(decision.reason, 'max attempts');
});

test('exhausted when the 15-minute cap is hit before max attempts', () => {
  assert.equal(LABEL_RETRY_MAX_TOTAL_MS, 15 * 60_000);
  const state = recordLabelFailure(undefined, NOW, 'BT send failed: timed out');
  const decision = decideLabelRetry(state, NOW + 15 * 60_000, { maxAttempts: 99 });
  assert.equal(decision.type, 'exhausted');
  assert.equal(decision.reason, 'time limit');
});

test('a sequence of BT failures is still retryable until exhausted, then not immediately retried', () => {
  let state = recordLabelFailure(undefined, NOW, new Error(BT_TIMEOUT));
  assert.equal(decideLabelRetry(state, NOW).type, 'wait'); // do not hammer the 5s loop
  assert.equal(decideLabelRetry(state, NOW + 45_000).type, 'retry');
  // one success path is simply dropping the state — no further retry
  assert.equal(decideLabelRetry(undefined, NOW + 60_000).type, 'print');
});
