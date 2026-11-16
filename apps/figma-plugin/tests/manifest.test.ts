import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync(path.join(__dirname, '../manifest.template.json'), 'utf8'));

describe('manifest template', () => {
  it('names the plugin Canonspec with the canonspec dev id', () => {
    expect(manifest.name).toBe('Canonspec');
    expect(manifest.id).toBe('canonspec-sync-dev');
    expect(manifest.networkAccess.reasoning).toBe("Sends the selected frames to your team's Canonspec server.");
  });
});
