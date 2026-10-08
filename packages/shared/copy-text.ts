// Shared by the viewer's and the curate board's copy-link buttons. The clipboard is a parameter
// because it can be missing (insecure origin) or refuse (permission): either way the button falls
// back to showing the link for copying by hand.
export type CopyResult = 'copied' | 'failed';

export async function copyText(text: string, clipboard: Pick<Clipboard, 'writeText'> | undefined): Promise<CopyResult> {
  if (!clipboard) return 'failed';
  try {
    await clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}
