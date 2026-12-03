// Loaded into the real entry with --import, before its own code: each message a test sends makes
// one fault that nothing in the entry catches. The texts are the ones main-faults.test.ts looks for.

const MARKER = 'fault-marker-5e2c9a';
const SECRET = 'fault-secret-81d4f0';

process.on('message', (kind) => {
  if (kind === 'exception') {
    setImmediate(() => {
      throw new Error(MARKER);
    });
  }
  if (kind === 'rejection') {
    void Promise.reject(new Error(MARKER));
  }
  if (kind === 'null') {
    setImmediate(() => {
      throw null;
    });
  }
  if (kind === 'secret') {
    // Shaped like a failed query, whose parameters Node's own report of the error would print.
    setImmediate(() => {
      throw Object.assign(new Error('a query failed'), { params: [SECRET] });
    });
  }
  if (kind === 'journal') {
    process.stderr.write('a line after the reader left\n');
  }
});
