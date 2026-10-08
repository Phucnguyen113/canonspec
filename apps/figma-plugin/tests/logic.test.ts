import { describe, expect, it } from 'vitest';
import { exceedsExportLimit, formatPreview, friendlyError, isCurrentLoad, keepsStatus, newScreenDefaults, pickProjectId, planUpdate, updateNotice } from '../src/logic';

describe('planUpdate', () => {
  it('previews when anchors may move, syncs straight away for visual-only and in-sync rows, does nothing otherwise', () => {
    expect(planUpdate('content_change')).toBe('preview');
    expect(planUpdate('unknown')).toBe('preview');
    expect(planUpdate('visual_change')).toBe('sync');
    expect(planUpdate('in_sync')).toBe('sync');
    expect(planUpdate('missing')).toBe('none');
    expect(planUpdate('checking')).toBe('none');
  });
});

describe('newScreenDefaults', () => {
  it('splits a bracketed or piped screen code off the frame name', () => {
    expect(newScreenDefaults('[Ad_L_001] Login_input')).toEqual({ code: 'Ad_L_001', name: 'Login_input' });
    expect(newScreenDefaults('Ad_CL_001| Table_Fit Screen')).toEqual({ code: 'Ad_CL_001', name: 'Table_Fit Screen' });
  });

  it('falls back to the trimmed name for both, within the server limits', () => {
    expect(newScreenDefaults('  Login  ')).toEqual({ code: 'Login', name: 'Login' });
    const long = 'x'.repeat(250);
    expect(newScreenDefaults(long)).toEqual({ code: 'x'.repeat(100), name: 'x'.repeat(200) });
  });
});

describe('formatPreview', () => {
  it('lists only the non-zero effects', () => {
    expect(formatPreview({ frameResized: false, willGoStale: 2, textChanged: 0, moved: 5, manualNeedsReview: 0, unchanged: 3, newArea: 1 }))
      .toBe('Anchors: 2 will go stale · 5 will move · 1 new areas');
  });

  it('says so when nothing is affected', () => {
    expect(formatPreview({ frameResized: false, willGoStale: 0, textChanged: 0, moved: 0, manualNeedsReview: 0, unchanged: 3, newArea: 0 }))
      .toBe('No anchor is affected.');
  });
});

describe('exceedsExportLimit', () => {
  it('checks each side at 2x against 16000px', () => {
    expect(exceedsExportLimit(8000, 1000)).toBe(false);
    expect(exceedsExportLimit(8000.5, 1000)).toBe(true);
    expect(exceedsExportLimit(1440, 9000)).toBe(true);
  });
});

describe('friendlyError', () => {
  it('maps known codes and falls back to the server message', () => {
    expect(friendlyError('screen_locked', 'x')).toContain('approved');
    expect(friendlyError('something_else', 'server said no')).toBe('server said no');
  });
});

describe('isCurrentLoad', () => {
  it('drops results of an older load or of another project', () => {
    expect(isCurrentLoad({ gen: 2, projectId: 'a' }, { gen: 2, projectId: 'a' })).toBe(true);
    expect(isCurrentLoad({ gen: 2, projectId: 'a' }, { gen: 3, projectId: 'a' })).toBe(false);
    expect(isCurrentLoad({ gen: 2, projectId: 'a' }, { gen: 2, projectId: 'b' })).toBe(false);
  });
});

describe('keepsStatus', () => {
  const only = new Set(['f1']);
  it('keeps shown rows outside the reloaded frames', () => {
    expect(keepsStatus({ frameNodeId: 'f2', status: 'in_sync' }, true, only)).toBe(true);
  });
  it('checks the reloaded frames, rows never shown, rows left on Checking, and every row of a full reload', () => {
    expect(keepsStatus({ frameNodeId: 'f1', status: 'in_sync' }, true, only)).toBe(false);
    expect(keepsStatus({ frameNodeId: 'f2', status: 'in_sync' }, false, only)).toBe(false);
    expect(keepsStatus({ frameNodeId: 'f2', status: 'checking' }, true, only)).toBe(false);
    expect(keepsStatus({ frameNodeId: 'f2', status: 'in_sync' }, true, null)).toBe(false);
  });
});

describe('pickProjectId', () => {
  const projects = [{ id: 'p1' }, { id: 'p2' }];
  it('keeps the saved project while the user can still edit it', () => {
    expect(pickProjectId('p2', projects)).toBe('p2');
  });
  it('falls back to the first editable project when the saved one is gone from the list', () => {
    expect(pickProjectId('gone', projects)).toBe('p1');
    expect(pickProjectId(undefined, projects)).toBe('p1');
  });
  it('is empty when no project is editable', () => {
    expect(pickProjectId('gone', [])).toBe('');
  });
});

describe('updateNotice', () => {
  const running = { version: '1.0.0', buildId: 'aaaaaaaa' };
  const latest = { version: '1.1.0', buildId: 'bbbbbbbb', builtAt: '2026-10-03T00:00:00.000Z' };

  it('names both builds when the server offers a different one', () => {
    expect(updateNotice(running, latest)).toBe('A newer plugin is available: 1.1.0 (bbbbbbbb). You are running 1.0.0 (aaaaaaaa).');
  });

  it('says nothing when the running build is the latest, or the server has none', () => {
    expect(updateNotice(running, { ...latest, buildId: 'aaaaaaaa' })).toBeNull();
    expect(updateNotice(running, null)).toBeNull();
  });
});
