import type { Answer, Sources } from './app.contract.d.ts';
import { accountGrants, accountSources } from './src/features/account/data.ts';
import { goalsSources } from './src/features/goals/data.ts';
import { kaizenSources } from './src/features/kaizen/data.ts';
import { modesSources } from './src/features/modes/data.ts';
import { todayGrants, todaySources } from './src/features/today/data.ts';

export const grants = [todayGrants, accountGrants].join('\n');

const sources: Sources = {
  ...todaySources,
  ...goalsSources,
  ...modesSources,
  ...kaizenSources,
  ...accountSources,
};

export const answer: Answer = (source, args, store, storage, native) =>
  sources[source](args, store, storage, native);
