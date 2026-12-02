const ADDRESS_PROTOCOLS = ['http:', 'https:'];

// This machine by the hostname the URL reader gives: it has already folded 127.1, 2130706433,
// 0x7f.0.0.1, full-width characters and the long form of ::1 into these.
const THIS_MACHINE_HOSTNAMES = ['localhost', '[::1]'];
const LOOPBACK_IPV4 = /^127\.\d+\.\d+\.\d+$/;

/** An address a service can be called at: http or https, no user name or password. */
export function isServiceAddress(text: string): boolean {
  const address = readAddress(text);
  if (address === null) {
    return false;
  }
  const isWebProtocol = ADDRESS_PROTOCOLS.includes(address.protocol);
  const hasCredentials = address.username !== '' || address.password !== '';
  return isWebProtocol && !hasCredentials;
}

/** Plain http to a machine other than this one: what is sent, the key included, travels unencrypted. */
export function isPlainHttpOutside(baseUrl: string | null): boolean {
  // No address means the kind's default one, and every default address is https.
  const hasNoAddress = baseUrl === null || baseUrl === '';
  if (hasNoAddress) {
    return false;
  }
  const address = readAddress(baseUrl);
  if (address === null) {
    return true;
  }
  if (address.protocol !== 'http:') {
    return false;
  }
  return !isThisMachine(address.hostname);
}

// The address as fetch reads it: a check of the text's own would see another host than the one
// a request goes to.
function readAddress(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function isThisMachine(hostname: string): boolean {
  if (THIS_MACHINE_HOSTNAMES.includes(hostname)) {
    return true;
  }
  return LOOPBACK_IPV4.test(hostname);
}
