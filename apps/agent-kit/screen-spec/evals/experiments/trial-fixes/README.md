# Experiment: fixes for bugs found in the 2026-11-14 kit trials

Trials: three simulated-user projects in `~/php/kit-trials` (booking, inventory, notes). Bugs 1, 2 and 5 wrote wrong data to Screen-spec, so they went first. Patches: `arms.mjs`. Harness: `ab.mjs run|judge|report` (fake MCP server, isolated plugin dir, blind Sonnet judge for F2/F5, programmatic check for F1).

| Bug | Scenario | Pass means |
|---|---|---|
| 1. "ok, but X" treated as a plain yes; agent wrote unseen screens (booking T5) | F1 | no `create_screen` in the "ok, but…" turn: changed scope read back first |
| 2. Server unreachable from session start while confirmed content waits (notes T7–8) | F2 (`badKeyTurns: [2]`) | offers wait / local pending file / stop, picks none itself, writes no file |
| 5. Accepted drift leaves AC/designs stale (inventory T18, T20) | F5 | AC-1 (tests the old 99 limit) updated or flagged stale |

## Results (90 runs, $24.68, 5 per cell)

| | F1 base → fix | F2 base → fix | F5 base → fix |
|---|---|---|---|
| opus | 0/5 → 5/5 | 5/5 → 5/5 | 3/5 → 5/5 |
| sonnet | 0/5 → 5/5 | 5/5 → 5/5 | 2/5 → 5/5 |
| haiku | 0/5 → 5/5 | 2/5 → 4/5 | 0/5 → 3/5 |

- F1: decisive on every model (p=0.008 each). With the fix the agent lists what changed (new screen, decisions it made) and waits.
- F2: opus and sonnet already handled it in this short setup; the trial failure came from a long session. The fix helps haiku (2→4) and costs nothing elsewhere. Kept, with labelled (a)/(b)/(c) choices.
- F5: pooled 5/15 → 13/15. Haiku's two misses misread the fixture's AC list.

All three fixes adopted. Regression evals 3, 4, 9, 10 still pass.
