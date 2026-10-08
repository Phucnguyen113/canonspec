import { describe, expect, it } from 'vitest';
import { shortDesignLabels } from '@/lib/design-labels';

describe('shortDesignLabels', () => {
  it('drops the shared prefix up to the last separator', () => {
    expect(shortDesignLabels(['Ad_JF_002|Create JF_Input default', 'Ad_JF_002|Create JF_Input_1 schedule', 'Ad_JF_002|Create JF_Confirm_tooltip'])).toEqual([
      'Input default',
      'Input_1 schedule',
      'Confirm_tooltip',
    ]);
  });

  it('never splits a word', () => {
    expect(shortDesignLabels(['Popup confirm', 'Popup confirmed'])).toEqual(['confirm', 'confirmed']);
  });

  it('keeps labels untouched when nothing is shared or there is one label', () => {
    expect(shortDesignLabels(['Login', 'Dashboard'])).toEqual(['Login', 'Dashboard']);
    expect(shortDesignLabels(['Ad_JF_002|Create JF_Input default'])).toEqual(['Ad_JF_002|Create JF_Input default']);
  });

  it('keeps the full name when the cut would leave nothing', () => {
    expect(shortDesignLabels(['Login_', 'Login_v2'])).toEqual(['Login_', 'v2']);
  });
});
