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

/** The counts of the run in their order: the field, its label and the number shown. */
export function countsShown(): (string | null | undefined)[][] {
  return [...document.querySelectorAll<HTMLElement>('dl > dd[data-probe=count]')].map((number) => [
    number.dataset.value,
    words(number.previousElementSibling),
    words(number),
  ]);
}

/** The rows of the reasons in their order, the unlisted one too: the words and the number. */
export function reasonsShown(): (string | null)[][] {
  return [...document.querySelectorAll('li[data-probe^=reason]')].map((row) =>
    [...row.querySelectorAll(':scope > p')].map(words),
  );
}

/** The models that wait, in their order: the lines of each, without its technical details. */
export function holdsShown(): (string | null)[][] {
  return [...document.querySelectorAll('li[data-probe=hold]')].map((row) =>
    [...row.querySelectorAll(':scope > p')].map(words),
  );
}

/** The jobs at work, in their order: the words of each. */
export function jobsShown(): (string | null)[] {
  return [...document.querySelectorAll('li[data-probe=job-at-work] > p')].map(words);
}
