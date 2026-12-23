import { shapes } from '../shapes/store.js';

export default function Caption() {
  return <div class="caption" style={{ position: 'absolute', top: '8px', right: '12px', zIndex: 'var(--z-hud)' }}>{shapes.value.length} shapes</div>;
}
