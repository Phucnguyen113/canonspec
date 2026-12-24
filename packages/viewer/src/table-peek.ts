// A table scrolls sideways inside `.sv-md-table`, and that wrapper (and the card around it) would
// cut off the popover of a ref chip in a cell. Such a popover goes to the browser's top layer,
// which nothing clips, placed by the chip's own rect. `position: fixed` alone is not enough: the
// callout card's backdrop-filter makes fixed children relative to the card.

const EDGE = 8;

/** Returns the clean-up, or undefined when the popover needs no help: outside a table, or in a
 * browser without the Popover API, where it stays as it is. */
export function floatTablePeek(peek: HTMLElement): (() => void) | undefined {
  const chip = peek.parentElement;
  if (!chip?.closest('.sv-md-table') || !peek.showPopover) return undefined;
  peek.setAttribute('popover', 'manual');
  peek.showPopover();
  const place = () => {
    // The button, which is taller than the span around it.
    const at = (chip.querySelector('.sv-ref') ?? chip).getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = peek;
    const viewport = document.documentElement;
    // Below the chip, or above it when only there is room.
    const above = at.bottom + height > viewport.clientHeight && at.top - height >= 0;
    peek.style.left = `${Math.max(EDGE, Math.min(at.left, viewport.clientWidth - width - EDGE))}px`;
    peek.style.top = `${above ? at.top - height : at.bottom}px`;
  };
  place();
  // Capture: scrolling happens in the card, the pane or the table as often as in the page.
  window.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  return () => {
    window.removeEventListener('scroll', place, true);
    window.removeEventListener('resize', place);
  };
}
