// On a page that shows an exported session (env.view), instead of the pills for working on one: what this is.
import { env } from '@live/runtime';
import './net.css';

export function ViewPill() {
  const { name, exported } = env.view;
  const when = Number.isFinite(exported) ? `, as it was on ${new Date(exported).toLocaleDateString()}` : '';
  return (
    <span class="net-pill net-pill-view" title={`“${name}”${when}. Play with it: nothing you change is kept, or seen by anyone else.`}>
      <span class="net-pill-name">{name}</span>
      <span class="net-muted">View only</span>
    </span>
  );
}
