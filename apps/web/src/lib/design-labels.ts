/**
 * Shortens a screen's design labels to the part that tells them apart. Figma frame names in one
 * screen mostly share a long prefix ("Ad_JF_002|Create JF_Input default",
 * "Ad_JF_002|Create JF_Confirm_tooltip"), and printing it on every tab is why the design tabs
 * used to wrap onto three rows. The cut only happens at a separator, so a word is never split,
 * and a label that would be left empty keeps its full name.
 */
export function shortDesignLabels(labels: string[]): string[] {
  if (labels.length < 2) return labels;
  let prefix = labels[0];
  for (const label of labels.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < label.length && prefix[i] === label[i]) i++;
    prefix = prefix.slice(0, i);
    if (!prefix) return labels;
  }
  // Back off to just after the last separator inside the shared part.
  const cut = Math.max(...['|', '_', ' ', '-', '/', ']'].map((sep) => prefix.lastIndexOf(sep))) + 1;
  if (cut <= 0) return labels;
  return labels.map((label) => label.slice(cut).trim() || label);
}
