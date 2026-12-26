import { computed, effect } from '@preact/signals';
import { openOutput } from '../../../lib/audioIO.js';
import { connect } from '../../../lib/streams.js';
import { blockKinds, streamsAt } from '../kinds.js';

export const dispose = blockKinds.add('speakers', {
  order: 40,
  label: 'Speakers',
  about: 'Plays what is wired to it. Several of them add up.',
  size: () => ({ w: 110, h: 60 }),
  ports: () => [{ name: 'in', type: 'audio', x: 55, y: 16 }],
  draw(ctx) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText('Speakers', 55, 44);
  },
  start(id) {
    const output = openOutput();
    const streams = computed(() => streamsAt(id, 'in').join('\n'));
    const off = effect(() => {
      if (!streams.value) return;
      const cut = streams.value.split('\n').map((s) => connect(s, output));
      return () => cut.forEach((f) => f());
    });
    return () => (off(), output.stop());
  },
});
