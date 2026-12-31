import { beforeEach } from 'vitest';
import { NOT_IN_DESKTOP } from './desktop';

beforeEach(({ task, skip }) => {
  const names = [task.name];
  for (let s = task.suite; s; s = s.suite) names.unshift(s.name);
  const reason = NOT_IN_DESKTOP[names.join(' > ')];
  if (reason) skip(reason);
});
