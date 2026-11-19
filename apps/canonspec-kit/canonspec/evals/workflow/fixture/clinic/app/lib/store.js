// Bookings kept in one JSON file (data/bookings.json), created empty on first run.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function createFileStore(file) {
  return {
    init() {
      if (!existsSync(file)) this.save([]);
    },
    load() {
      if (!existsSync(file)) return [];
      return JSON.parse(readFileSync(file, 'utf8'));
    },
    save(bookings) {
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      writeFileSync(temp, `${JSON.stringify(bookings, null, 2)}\n`);
      renameSync(temp, file);
    },
  };
}
