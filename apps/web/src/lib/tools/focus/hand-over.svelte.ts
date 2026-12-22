import { onDestroy, tick } from 'svelte';

const HOMES = 'data-focus-to';

// The ids a control's blocks name, the nearest block first.
function homesOf(held: Element): string[] {
  const ids: string[] = [];
  let block = held.closest(`[${HOMES}]`);
  while (block !== null) {
    ids.push(...(block.getAttribute(HOMES) ?? '').split(/\s+/));
    block = block.parentElement?.closest(`[${HOMES}]`) ?? null;
  }
  return ids;
}

// Tries each place in turn until the focus is somewhere again: on the place, or wherever the place's
// own handler passed it at once. A place that is hidden, or takes no focus at all, leaves the focus
// where it was and is passed over. One that is switched off is not tried.
function giveTo(ids: string[], held: Element): void {
  for (const id of ids) {
    const home = document.getElementById(id);
    if (home !== null && !home.matches(':disabled')) {
      home.focus();
      if (!isLeftBy(held)) {
        return;
      }
    }
  }
}

// The control can no longer hold the focus, and nothing else took it. The window takes the focus
// off a control that is switched off, at once or at its next frame; happy-dom leaves it there.
// Both count.
function isLeftBy(held: Element): boolean {
  const isLost = !held.isConnected || held.matches(':disabled');
  const now = document.activeElement;
  return isLost && (now === document.body || now === held);
}

// The control was only moved on the page: the window drops the focus of a moved element. Asked only
// after `isLeftBy` said no, so the control is on the page and in use.
function isDroppedBy(held: Element): held is HTMLElement {
  const wasOnControl = held instanceof HTMLElement && held !== document.body;
  return wasOnControl && document.activeElement === document.body;
}

/**
 * Hands on the keyboard's focus of a control that can no longer hold it. Call it while a component
 * is set up, in the component whose own markup, or whose children, hold the controls: a call in a
 * child that stands after the block that leaves comes too late. `watch` reads every state that
 * takes controls off the page, switches them off or changes their order, and what an effect that
 * writes such a state reads.
 *
 * A block names the places for the focus of its controls: `data-focus-to`, ids separated by blanks
 * or line breaks. When a watched state changes, the control that had the focus is looked at after
 * the change. If it left the page, or stayed and is switched off, and nothing else took the focus,
 * the places are tried in turn until one takes it: the nearest block's places first, in the order
 * written. A place that is not on the page, is switched off, is hidden or takes no focus at all is
 * passed over. The places are read before the change and looked up after it, so a place that comes
 * with the same change counts.
 *
 * A control that was only moved on the page gets its focus back, and the page is not scrolled. A
 * focus that was on nothing stays on nothing, a control that stays in use keeps it, and a
 * component that is gone hands nothing over.
 *
 * Not covered: a control that leaves by a transition, or that is hidden or made inert while it
 * stays on the page. Its focus is lost.
 */
export function handOverFocus(watch: () => void): void {
  let isGone = false;
  onDestroy(() => {
    isGone = true;
  });
  $effect.pre(() => {
    watch();
    const held = document.activeElement;
    const homes = held === null ? [] : homesOf(held);
    void tick().then(() => {
      if (isGone || held === null) {
        return;
      }
      if (isLeftBy(held)) {
        giveTo(homes, held);
      } else if (isDroppedBy(held)) {
        held.focus({ preventScroll: true });
      }
    });
  });
}
