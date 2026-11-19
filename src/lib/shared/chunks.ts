// One copy of the batch splitter.

/** Consecutive slices of `size` items (the last may be shorter); [] for []. */
export const chunks = <T>(xs: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / size) }, (_, i) =>
    xs.slice(i * size, i * size + size),
  );
