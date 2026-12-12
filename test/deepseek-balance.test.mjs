import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeepSeekBalanceResponse } from '../dist-electron/core.mjs';

test('parseDeepSeekBalanceResponse parses CNY balance with granted + topped_up breakdown', () => {
  const parsed = parseDeepSeekBalanceResponse({
    is_available: true,
    balance_infos: [
      {
        currency: 'CNY',
        total_balance: '18.50',
        granted_balance: '3.50',
        topped_up_balance: '15.00',
      },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.isAvailable, true);
  assert.equal(parsed.balanceText, '¥18.50');
  assert.equal(parsed.detailNote, '充值 ¥15.00 + 赠送 ¥3.50');
});

test('parseDeepSeekBalanceResponse handles multi-currency and insufficient balance', () => {
  const multi = parseDeepSeekBalanceResponse({
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '10.00', granted_balance: '0.00', topped_up_balance: '10.00' },
      { currency: 'USD', total_balance: '2.50', granted_balance: '0.00', topped_up_balance: '2.50' },
    ],
  });
  assert.equal(multi?.balanceText, '¥10.00 / $2.50');
  assert.equal(multi?.detailNote, undefined);

  const empty = parseDeepSeekBalanceResponse({
    is_available: false,
    balance_infos: [{ currency: 'CNY', total_balance: '0.00' }],
  });
  assert.equal(empty?.isAvailable, false);
  assert.equal(empty?.balanceText, '¥0.00（余额不足）');

  assert.equal(parseDeepSeekBalanceResponse(null), null);
});
