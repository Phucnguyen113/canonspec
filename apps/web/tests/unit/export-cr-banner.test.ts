// The customer export names the change request by code only: CR titles are written for the team.
import { describe, expect, it } from 'vitest';
import { changeRequestBannerText } from '@/lib/export/change-request-banner';

const TEMPLATE = 'This screen is being changed in {code} and is not approved yet.';

describe('changeRequestBannerText', () => {
  it('shows the CR code and never the title', () => {
    const text = changeRequestBannerText({ code: 'CR-3', status: 'open', title: 'Client said the price is too high' }, TEMPLATE);
    expect(text).toBe('This screen is being changed in CR-3 and is not approved yet.');
    expect(text).not.toContain('price');
  });

  it('says nothing for a planned hold or no CR', () => {
    expect(changeRequestBannerText({ code: 'CR-3', status: 'proposed', title: 't', planned: true }, TEMPLATE)).toBeUndefined();
    expect(changeRequestBannerText(undefined, TEMPLATE)).toBeUndefined();
  });
});
