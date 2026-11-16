// Statistics shared by the experiment reports and the benchmark analysis.

export function lfact(n) { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; }

// Two-sided Fisher exact test, table [[a,b],[c,d]] (row 1: a passes, b fails; row 2: c passes, d fails).
// Sums every table with the same margins that is no more likely than the observed one.
export function fisher(a, b, c, d) {
  const n = a + b + c + d, r1 = a + b, c1 = a + c;
  const p = (x) => Math.exp(lfact(r1) + lfact(n - r1) + lfact(c1) + lfact(n - c1) - lfact(n) - lfact(x) - lfact(r1 - x) - lfact(c1 - x) - lfact(n - r1 - c1 + x));
  const p0 = p(a);
  let s = 0;
  for (let x = Math.max(0, c1 - (n - r1)); x <= Math.min(r1, c1); x++) { const px = p(x); if (px <= p0 * (1 + 1e-9)) s += px; }
  return Math.min(1, s);
}
