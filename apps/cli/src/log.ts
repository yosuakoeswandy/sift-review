// What Sift does, one line per event, for `sift serve`. Local mode logs
// nothing here. A field holds names, numbers and Sift's own sentences, never
// code, a token or a key: callers pass only those.

export type LogValue = string | number | boolean | null;

export type Logger = (event: string, fields?: Record<string, LogValue>) => void;

/** Logs nothing. */
export const silent: Logger = () => undefined;

/** One JSON object per line: the time, the event, then its fields. */
export function jsonLines(write: (line: string) => void = (line) => console.log(line)): Logger {
  return (event, fields = {}) => {
    write(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
  };
}
