import type { JSX } from 'preact';
import { RefChip } from './ref-chip';
import { parseSpecMarkdown, type SpecMdBlock, type SpecMdInline, type SpecMdList } from '@screen-spec/shared';

// Spec logic, formatted. All structure comes from parseSpecMarkdown (packages/shared, where the
// tests are); this only maps the tree to elements. Elements only, never innerHTML, so author
// text is always escaped. A <div>, not a <p>: a list cannot live inside a paragraph.

function inline(nodes: SpecMdInline[]): JSX.Element[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return <span key={i}>{n.v}</span>;
      case 'br':
        return <br key={i} />;
      case 'strong':
        return <strong key={i}>{inline(n.c)}</strong>;
      case 'code':
        return <code key={i}>{n.v}</code>;
      case 'ref':
        return <RefChip key={i} kind={n.kind} id={n.id} label={n.label} />;
      case 'link':
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
            {inline(n.c)}
          </a>
        );
    }
  });
}

function list(l: SpecMdList, key: number): JSX.Element {
  const items = l.items.map((item, i) => (
    <li key={i}>
      {inline(item.c)}
      {item.sub && list(item.sub, 0)}
    </li>
  ));
  return l.t === 'ul' ? <ul key={key}>{items}</ul> : <ol key={key} start={l.start}>{items}</ol>;
}

function block(b: SpecMdBlock, i: number): JSX.Element {
  // Checked as 'h' / 'p' first, not 'ul' || 'ol': SpecMdList's `t` is itself a union ('ul' | 'ol'),
  // so TS can't narrow it out of an early-return negation -- the later `b.c` accesses would see
  // `SpecMdList | { t: 'p'; c }` and fail to typecheck. Testing the literal-`t` members first
  // narrows cleanly, leaving SpecMdList as the only case in the final branch.
  if (b.t === 'h') return <p key={i} className="sv-md-h">{inline(b.c)}</p>;
  if (b.t === 'p') return <p key={i}>{inline(b.c)}</p>;
  return list(b, i);
}

export function SpecText({ text, className }: { text: string; className?: string }) {
  return <div className={`sv-md${className ? ` ${className}` : ''}`}>{parseSpecMarkdown(text).map(block)}</div>;
}
