const CHANNEL_SEPARATOR = ',';

/**
 * The channels a client named, whether they came as one comma list or as a list whose items may
 * hold commas too; null, every channel, when it named none.
 */
export function channelsOf(value: string | readonly string[] | undefined): string[] | null {
  if (value === undefined) {
    return null;
  }
  const items = typeof value === 'string' ? [value] : value;
  const names = items.flatMap((item) => item.split(CHANNEL_SEPARATOR));
  const channels = names.filter((name) => name !== '');
  return channels.length === 0 ? null : channels;
}
