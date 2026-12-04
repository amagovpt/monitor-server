let current = 0;

/** Deterministic counter shared by the builders (Jest restarts it for every test file). */
export const nextSequence = (): number => ++current;
