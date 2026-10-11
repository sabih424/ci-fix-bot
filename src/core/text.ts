// CSI sequences (colors, cursor), charset designations like ESC ( B (mypy's
// colored output emits these), and other two-byte escapes.
// eslint-disable-next-line no-control-regex
export const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[()][0-9A-Za-z]|\u001b[@-_]/g;

/** Leading ISO timestamp GitHub adds to every job log line. */
export const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;

// Job logs downloaded from GitHub start with a UTF-8 byte order mark.
const BOM = new RegExp('^' + String.fromCharCode(0xfeff));

/** Strip the runner timestamp, ANSI escapes and a trailing CR from one line. */
export function plainLine(line: string): string {
  return line.replace(TIMESTAMP, '').replace(ANSI, '').replace(/\r$/, '');
}

export function plainLines(text: string): string[] {
  return text.replace(BOM, '').split(/\r?\n/).map(plainLine);
}
