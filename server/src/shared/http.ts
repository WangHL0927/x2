// Write endpoints whose response the console never reads return this marker; the envelope turns it into null.
export const emptyResult = {};
// The console reads nothing back from these writes; it refetches the lists it shows.
export const done = async (work: Promise<unknown>) => { await work; return emptyResult; };
