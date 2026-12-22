import { onDestroy, tick } from 'svelte';

const HOMES = 'data-focus-to';

// The ids a control's blocks name, the nearest block first.
function homesOf(held: Element): string[] {
  const ids: string[] = [];
  let block = held.closest(`[${HOMES}]`);
  while (block !== null) {
    ids.push(...(block.getAttribute(HOMES) ?? '').split(' '));
    block = block.parentElement?.closest(`[${HOMES}]`) ?? null;
  }
  return ids;
}

function canTake(home: HTMLElement | null): home is HTMLElement {
  return home !== null && !home.matches(':disabled');
}

// The control can no longer hold the focus, and nothing else took it.
function isLeftBy(held: Element): boolean {
  const isLost = !held.isConnected || held.matches(':disabled');
  const now = document.activeElement;
  return isLost && (now === document.body || now === held);
}

/**
 * Hands on the keyboard's focus of a control that can no longer hold it. Call it while a component
 * is set up. `watch` reads every state that takes controls off the page or switches them off, and
 * what an effect that writes such a state reads.
 *
 * A block names the places for the focus of its controls: `data-focus-to`, ids separated by a
 * blank. When a watched state changes, the control that had the focus is looked at after the
 * change. If it left the page, or stayed and is switched off, and nothing else took the focus, the
 * first named place that is on the page and not switched off takes it: the nearest block's places
 * first, in the order written. The places are read before the change and looked up after it, so a
 * place that comes with the same change counts.
 *
 * A focus that was on nothing stays on nothing, a control that stays in use keeps it, and a
 * component that is gone hands nothing over.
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
      if (!isGone && held !== null && isLeftBy(held)) {
        homes
          .map((id) => document.getElementById(id))
          .find(canTake)
          ?.focus();
      }
    });
  });
}
