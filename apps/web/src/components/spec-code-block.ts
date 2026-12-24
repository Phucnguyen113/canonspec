import CodeBlock, { type CodeBlockOptions } from '@tiptap/extension-code-block';
import { isMermaidInfo } from '@canonspec/shared';
import { mountDiagram } from '@/lib/mermaid-diagram';

export interface SpecCodeBlockOptions extends CodeBlockOptions {
  /** Shown over the code of a diagram that cannot be drawn. */
  diagramError: string;
}

// The editor's side of a fenced block: code to edit, and in a read-only field a Mermaid one is its
// drawing. The `language` attribute is the whole info string (spec-markdown-doc.ts).
export const SpecCodeBlock = CodeBlock.extend<SpecCodeBlockOptions>({
  addOptions() {
    return { ...this.parent!(), diagramError: '' };
  },
  addNodeView() {
    return ({ node, editor }) => {
      if (editor.isEditable || !isMermaidInfo(String(node.attrs.language ?? ''))) {
        const dom = document.createElement('pre');
        return { dom, contentDOM: dom.appendChild(document.createElement('code')) };
      }
      const dom = document.createElement('div');
      dom.className = 'spec-diagram';
      return { dom, ignoreMutation: () => true, destroy: mountDiagram(dom, node.textContent, this.options.diagramError) };
    };
  },
  // Tiptap's plugin turns any paste from VS Code into a code block. Authors paste spec text from there.
  addProseMirrorPlugins() {
    return [];
  },
});
