// The pill row at the bottom of the page. Modules add their own pills in front of the app's:
//   const off = addPill('metronome', { Pill: MetronomePill, order: 10 });   export const dispose = off;
// `Pill` is a component, usually a <button class="net-pill">. Lower `order` is further left.
// Pills are for the page and the session: engine, windows, modules, changes, transport switches. What one plays, or what
// belongs to the piece (instruments, controls, material), goes on the canvas: addCanvasItem (app/canvas/items.js). When
// unsure: canvas.
// To remove one, delete its file or the addPill line; a file that is no longer imported keeps running until a reload.
import { useRef, useEffect } from 'preact/hooks';
import { registry } from '../lib/registry.js';
import { rememberScroll, storedScroll } from './scrollMemory.js';

const pills = registry('pills');
export const addPill = (id, pill) => pills.add(id, pill);

// The row keeps its sideways scroll across reloads.
export function PillRow({ children }) {
  const ref = useRef(null);
  useEffect(() => {
    const [saved, save] = storedScroll('redaw.pills.scroll');
    return rememberScroll(ref.current, saved, save);
  }, []);
  return (
    <div class="net-pills" ref={ref}>
      {pills.all().map(({ id, Pill }) => (
        <Pill key={id} />
      ))}
      {children}
    </div>
  );
}
