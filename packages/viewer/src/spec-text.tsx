import type { JSX } from 'preact';
import { useContext, useEffect, useRef } from 'preact/hooks';
import { RefChip } from './ref-chip';
import { RefsContext } from './refs-context';
import { isMermaidInfo, parseSpecMarkdown, type SpecMdBlock, type SpecMdInline, type SpecMdList, type SpecMdTable } from '@canonspec/shared';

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
      case 'em':
        return <em key={i}>{inline(n.c)}</em>;
      case 'del':
        return <del key={i}>{inline(n.c)}</del>;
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

// Every row is padded to
// the header's width and extra cells are dropped, so a ragged source row cannot shift columns.
// Each cell's inline nodes sit in their own keyed <th>/<td>: inline() keys restart per cell.
function table(b: SpecMdTable, key: number): JSX.Element {
  const width = b.head.length;
  const cells = (row: SpecMdInline[][]) => Array.from({ length: width }, (_, c) => row[c] ?? []);
  return (
    <div key={key} className="sv-md-table">
      <table>
        <thead>
          <tr>
            {b.head.map((cell, c) => (
              <th key={c}>{inline(cell)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {b.rows.map((row, r) => (
            <tr key={r}>
              {cells(row).map((cell, c) => (
                <td key={c}>{inline(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Code({ code }: { code: string }) {
  return (
    <pre className="sv-md-code">
      <code>{code}</code>
    </pre>
  );
}

// Preact renders the empty box only; what is in it belongs to the host.
function Diagram({ source }: { source: string }) {
  const mount = useContext(RefsContext)?.mountDiagram;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => (mount && box.current ? mount(box.current, source) : undefined), [mount, source]);
  return mount ? <div ref={box} className="sv-md-diagram" /> : <Code code={source} />;
}

function block(b: SpecMdBlock, i: number): JSX.Element {
  // Checked as 'h' / 'p' first, not 'ul' || 'ol': SpecMdList's `t` is itself a union ('ul' | 'ol'),
  // so TS can't narrow it out of an early-return negation -- the later `b.c` accesses would see
  // `SpecMdList | { t: 'p'; c }` and fail to typecheck. Testing the literal-`t` members first
  // narrows cleanly, leaving SpecMdList as the only case in the final branch.
  if (b.t === 'h') return <p key={i} className="sv-md-h">{inline(b.c)}</p>;
  if (b.t === 'p') return <p key={i}>{inline(b.c)}</p>;
  if (b.t === 'table') return table(b, i);
  if (b.t === 'code') return isMermaidInfo(b.info) ? <Diagram key={i} source={b.v} /> : <Code key={i} code={b.v} />;
  if (b.t === 'quote') return <blockquote key={i}>{b.c.map(block)}</blockquote>;
  return list(b, i);
}

export function SpecText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`sv-md${className ? ` ${className}` : ''}`}>{parseSpecMarkdown(text, { tables: true }).map(block)}</div>
  );
}
