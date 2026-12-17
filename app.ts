import type { Answer, Sources } from './app.contract.d.ts';
import { todayGrants, todaySources } from './src/features/today/data.ts';

export const grants = [todayGrants].join('\n');

const sources: Sources = {
  ...todaySources,
};

export const answer: Answer = (source, args, store, storage, native) =>
  sources[source](args, store, storage, native);
