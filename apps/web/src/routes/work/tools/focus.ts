/** Whether the focus is on nothing in the page: the element that had it is gone. */
export function isFocusLost(): boolean {
  const focused = document.activeElement;
  return focused === null || focused === document.body || !focused.isConnected;
}
