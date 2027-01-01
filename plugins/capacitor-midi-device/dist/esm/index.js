import { registerPlugin } from '@capacitor/core';
const CapacitorMIDIDevice = registerPlugin('CapacitorMIDIDevice', {
    web: () => import('./web').then(m => new m.CapacitorMIDIDeviceWeb()),
});
export * from './definitions';
export { CapacitorMIDIDevice };
//# sourceMappingURL=index.js.map