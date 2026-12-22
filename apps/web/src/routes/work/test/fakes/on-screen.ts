/** The element of this data-probe name, or null. */
export function probe(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

/** The words of an element, null when it is not on the page. */
export function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

/** The lines of an alert, without its technical details. */
export function alertLines(name: string): (string | null)[] {
  return [...document.querySelectorAll(`[data-probe=${name}][role=alert] > p`)].map(words);
}

function commandButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('button[data-probe=run-action]')];
}

/** The commands the page offers, by the words of their buttons. */
export function commandsShown(): (string | null)[] {
  return commandButtons().map(words);
}

/** The button of a command, which must be on the page. */
export function commandButton(action: string): HTMLButtonElement {
  const button = commandButtons().find(({ dataset }) => dataset.value === action);
  if (button === undefined) {
    throw new Error(`The command ${action} is not on the page.`);
  }
  return button;
}
