// Every history row written while a screen is in an open Change Request must carry its id.
// A text scan: any source file that creates a SpecRevision, AcRevision or DesignRevision must
// mention changeRequestId, so a new write site cannot silently skip the stamp.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../../src');
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const WRITES = /\b(specRevision\.createMany|specRevision\.create|acRevision\.create|designRevision\.create|screenVersion\.create)\b/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return entry === 'generated' ? [] : walk(full);
    return /\.tsx?$/.test(entry) ? [full] : [];
  });
}

describe('history write sites stamp changeRequestId', () => {
  it('every file creating a history row mentions changeRequestId', () => {
    const offenders: string[] = [];
    let sites = 0;
    for (const file of walk(SRC)) {
      const source = stripComments(readFileSync(file, 'utf8'));
      if (!WRITES.test(source)) continue;
      sites++;
      if (!source.includes('changeRequestId')) offenders.push(path.relative(SRC, file));
    }
    expect(sites).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
