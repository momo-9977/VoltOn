'use strict';
// Integer minor units. Round only once, at the end of the calculation.
(function (root) {
  function payout(stake, mines, opened, rtp, cap) {
    if (!opened) return 0;
    if (!Number.isInteger(opened) || opened < 1 || opened > 25 - mines) throw new RangeError('opened');
    let a = BigInt(stake) * BigInt(rtp),
      b = 10000n;
    for (let i = 0; i < opened; i++) {
      a *= BigInt(25 - i);
      b *= BigInt(25 - mines - i);
    }
    return Math.min(cap, Number(a / b));
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { payout };
  else root.minePayout = payout;
})(globalThis);
