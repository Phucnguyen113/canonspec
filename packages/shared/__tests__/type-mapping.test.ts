import { describe, expect, it } from 'vitest';
import { mapRawItemType } from '../type-mapping';

describe('mapRawItemType', () => {
  it('maps every real value seen more than once in the real workbook', () => {
    expect(mapRawItemType('Button')).toBe('Button');
    expect(mapRawItemType('Text')).toBe('Text');
    expect(mapRawItemType('Label')).toBe('Text');
    expect(mapRawItemType('Tab')).toBe('Tab');
    expect(mapRawItemType('Text box')).toBe('Textbox');
    expect(mapRawItemType('Text area')).toBe('Textbox');
    expect(mapRawItemType('Icon (clickable)')).toBe('Icon');
    expect(mapRawItemType('Icon (unclickable)')).toBe('Icon');
    expect(mapRawItemType('Dropdown')).toBe('Dropdown');
    expect(mapRawItemType('Tag')).toBe('Tag');
    expect(mapRawItemType('Badge')).toBe('Tag');
    expect(mapRawItemType('Textlink')).toBe('Link');
    expect(mapRawItemType('Radio button')).toBe('Radio');
    expect(mapRawItemType('Image')).toBe('Image');
    expect(mapRawItemType('Checkbox')).toBe('Checkbox');
    expect(mapRawItemType('Datepicker')).toBe('Datepicker');
    expect(mapRawItemType('Date picker')).toBe('Datepicker');
    expect(mapRawItemType('Timepicker')).toBe('Datepicker');
    expect(mapRawItemType('Switch')).toBe('Switch');
    expect(mapRawItemType('Toggle button')).toBe('Switch');
  });

  it('is case-insensitive and trims whitespace', () => {
    expect(mapRawItemType('  button  ')).toBe('Button');
    expect(mapRawItemType('DROPDOWN')).toBe('Dropdown');
  });

  it('falls back to Other for unrecognized or rare values instead of throwing', () => {
    expect(mapRawItemType('Accordion')).toBe('Other');
    expect(mapRawItemType('Some typo nobody has seen')).toBe('Other');
    expect(mapRawItemType('')).toBe('Other');
  });
});
