// Selection -> the design root a spec writer means. Deliberately NOT resolveScreenFrame's
// "nearest FRAME" rule: on the canvas a click usually selects a direct child of the screen, and
// those are often FRAMEs themselves ("Header", "Form"). The root is the top-level node under its
// page or section, accepted when it is frame-like.
import { isScreenRootType } from '@screen-spec/shared/resolve-screen-root';

export interface RootSourceNode {
  id: string;
  name: string;
  type: string;
  parent: RootSourceNode | null;
}

const CONTAINERS = new Set(['DOCUMENT', 'PAGE', 'SECTION']);

export function resolveScreenRoot(node: RootSourceNode): RootSourceNode | null {
  let current = node;
  while (current.parent && !CONTAINERS.has(current.parent.type)) current = current.parent;
  return isScreenRootType(current.type) ? current : null;
}
