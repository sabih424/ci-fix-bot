export const FAILURE_CLASSES = [
  'lint',
  'format',
  'type',
  'import_dep',
  'test_assert',
  'other',
] as const;

export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** A place in the repo the log points at. Paths are repo-relative. */
export interface Location {
  file: string;
  line: number;
  col?: number;
  /** Tool rule code, e.g. F401 or return-value. */
  code?: string;
}
