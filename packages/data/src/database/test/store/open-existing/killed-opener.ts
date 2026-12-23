import { openExistingLocalDatabase } from '../../../store/open.ts';
import { ownConnection } from '../../../store/own-connection.ts';

// The program the kill test ends outright, run by Node from its source: it opens the database its
// one argument's folder already has, writes a row it does not commit, says so and holds on. A
// parent that dies closes its stdin, and it ends then.

const dataFolder = process.argv[2];
if (dataFolder === undefined) {
  throw new Error('the data folder is missing');
}
process.stdin.on('end', () => process.exit(1));
process.stdin.resume();

// What PostgreSQL prints goes where the test looks when the row does not come.
const onLog = (text: string): void => {
  process.stderr.write(text);
};
const open = await openExistingLocalDatabase({ dataFolder, onLog, bringForward: false });
if (open.kind !== 'opened') {
  throw new Error(`the database was not opened: ${JSON.stringify(open)}`);
}
const connection = await ownConnection(open.database.db);
await connection.query('begin');
await connection.query('insert into kept values (2)');
process.stdout.write('row written\n');
