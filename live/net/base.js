// Which generation of the base a session was made on, stamped into its document (meta.base) when it is
// created. Raise BASE (session.js) when the base drops or reworks something sessions build on, so that
// their own code can't be expected to merge onto it. Sessions without a stamp are from before modules,
// when the base had the timeline, clips, layers and masks (git tag pre-modules).
import { computed } from '@preact/signals';
import { BASE, handle, version } from './session.js';

/** Whether the open session was made on an older base: its code isn't merged onto this one automatically. */
export const outdated = computed(() => {
  version.value;
  const h = handle.value;
  return !!h && !((h.doc()?.meta?.base ?? 0) >= BASE);
});
