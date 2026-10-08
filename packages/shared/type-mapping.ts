// Maps the raw Type strings found in real customer spec spreadsheets to `ItemType`. Built
// from a frequency count across a real 36-screen workbook (see phase-03 plan) -- covers
// every value seen more than once; anything else (typos, one-off values, a type this table
// hasn't seen yet) falls through to 'Other' rather than throwing, since an unrecognized
// Type must never block import.
import { ITEM_TYPES, type ItemType } from './specbundle.schema';

const RAW_TYPE_TO_ITEM_TYPE: Record<string, ItemType> = {
  button: 'Button',
  text: 'Text',
  label: 'Text',
  tab: 'Tab',
  'text box': 'Textbox',
  'text area': 'Textbox',
  input: 'Textbox',
  'icon (clickable)': 'Icon',
  'icon (unclickable)': 'Icon',
  dropdown: 'Dropdown',
  tag: 'Tag',
  badge: 'Tag',
  textlink: 'Link',
  'radio button': 'Radio',
  image: 'Image',
  'image preview area': 'Image',
  checkbox: 'Checkbox',
  datepicker: 'Datepicker',
  'date picker': 'Datepicker',
  timepicker: 'Datepicker',
  switch: 'Switch',
  'toggle button': 'Switch',
};

export function mapRawItemType(raw: string): ItemType {
  const key = raw.trim().toLowerCase();
  const mapped = RAW_TYPE_TO_ITEM_TYPE[key];
  return mapped && ITEM_TYPES.includes(mapped) ? mapped : 'Other';
}
