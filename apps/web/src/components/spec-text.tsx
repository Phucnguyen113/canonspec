import { isMermaidInfo, parseSpecMarkdown, type SpecMdBlock, type SpecMdInline, type SpecMdList } from '@canonspec/shared';
import { MermaidDiagram } from '@/components/mermaid-diagram';

// Spec text to read, formatted: acceptance criteria, questions, version history. The app's own
// counterpart of the viewer's spec-text.tsx (Preact, its own styles), on the same parser. Plain
// elements, so it renders on the server and costs nothing per row; SpecMarkdownField is for a
// text that is edited or has language tabs. A ref shows its stored label, without a link.

function inline(nodes: SpecMdInline[]): React.ReactNode[] {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.v;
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
        return n.label;
      case 'link':
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
            {inline(n.c)}
          </a>
        );
    }
  });
}

function list(l: SpecMdList, key: number): React.ReactElement {
  const items = l.items.map((item, i) => (
    <li key={i}>
      {inline(item.c)}
      {item.sub && list(item.sub, 0)}
    </li>
  ));
  return l.t === 'ul' ? (
    <ul key={key}>{items}</ul>
  ) : (
    <ol key={key} start={l.start}>
      {items}
    </ol>
  );
}

function block(b: SpecMdBlock, i: number): React.ReactElement {
  if (b.t === 'p') return <p key={i}>{inline(b.c)}</p>;
  // Not an <h*>: the text sits inside a row of the page, whose outline is not the author's.
  if (b.t === 'h') {
    return (
      <p key={i} className="font-semibold">
        {inline(b.c)}
      </p>
    );
  }
  if (b.t === 'quote') return <blockquote key={i}>{b.c.map(block)}</blockquote>;
  if (b.t === 'code') {
    return isMermaidInfo(b.info) ? (
      <MermaidDiagram key={i} source={b.v} />
    ) : (
      <pre key={i}>
        <code>{b.v}</code>
      </pre>
    );
  }
  if (b.t === 'table') {
    // Rows are held to the header's width, as in the viewer: short ones padded, extra cells dropped.
    return (
      <div key={i} className="tableWrapper">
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
                {b.head.map((_, c) => (
                  <td key={c}>{inline(row[c] ?? [])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return list(b, i);
}

export function SpecText({ text, className }: { text: string; className?: string }) {
  return <div className={`spec-text${className ? ` ${className}` : ''}`}>{parseSpecMarkdown(text, { tables: true }).map(block)}</div>;
}
