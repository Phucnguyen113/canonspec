'use client';

import { mergeAttributes, Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { formatRefTargetLabel, refKey, SPEC_REF_KINDS, type SpecRefKind } from '@screen-spec/shared';
import { SpecRefChip } from '@/components/spec-ref-chip';
import { useSpecRefs } from '@/components/spec-ref-context';

// The editor's side of a tham chiếu spec: one atom node, so a ref is deleted and moved as a
// unit and nobody can type half a token into it. spec-markdown-doc.ts owns its Markdown form;
// adding an attribute here without teaching that file would silently drop it on save.

export interface SpecRefOptions {
  // The language tab this editor belongs to -- chips label targets in it.
  language: string;
}

function toKind(value: unknown): SpecRefKind {
  return typeof value === 'string' && (SPEC_REF_KINDS as readonly string[]).includes(value) ? (value as SpecRefKind) : 'node';
}

function SpecRefView({ node, extension }: ReactNodeViewProps) {
  const refs = useSpecRefs();
  const kind = toKind(node.attrs.kind);
  const key = refKey(kind, String(node.attrs.id));
  const target = refs?.targets[key];
  const { language } = extension.options as SpecRefOptions;
  const label = target && refs ? formatRefTargetLabel(target, language, refs.languages) : String(node.attrs.label);
  return (
    <NodeViewWrapper as="span" className="inline">
      <SpecRefChip kind={kind} label={label} broken={refs?.isBroken(key) ?? false} href={target && refs ? refs.hrefFor(target) : undefined} />
    </NodeViewWrapper>
  );
}

export const SpecRef = Node.create<SpecRefOptions>({
  name: 'specRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addOptions() {
    return { language: '' };
  },
  addAttributes() {
    // renderHTML: () => ({}) on each -- the span below writes its own data-* attributes, and
    // the default would put a bare `id` attribute on the DOM node.
    return {
      kind: { default: 'node', parseHTML: (el) => el.getAttribute('data-kind'), renderHTML: () => ({}) },
      id: { default: '', parseHTML: (el) => el.getAttribute('data-id'), renderHTML: () => ({}) },
      label: { default: '', parseHTML: (el) => (el.textContent ?? '').replace(/^@/, ''), renderHTML: () => ({}) },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-spec-ref]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-spec-ref': '', 'data-kind': node.attrs.kind, 'data-id': node.attrs.id }), `@${node.attrs.label}`];
  },
  renderText({ node }) {
    return `@${node.attrs.label}`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(SpecRefView);
  },
});
