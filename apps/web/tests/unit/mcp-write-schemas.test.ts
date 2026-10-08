import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ITEM_TYPES } from '@screen-spec/shared';
import { itemTypeSchema } from '@/lib/mcp/write-schemas';

describe('itemTypeSchema', () => {
  it('publishes the vocabulary in its JSON schema so a client can see it before calling', () => {
    expect(z.toJSONSchema(itemTypeSchema)).toMatchObject({ enum: ITEM_TYPES });
  });

  it('keeps the actionable error message', () => {
    const result = itemTypeSchema.safeParse('TextInput');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe(`must be one of: ${ITEM_TYPES.join(', ')}`);
  });
});
