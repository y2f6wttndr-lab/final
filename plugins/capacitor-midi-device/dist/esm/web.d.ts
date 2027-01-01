import { WebPlugin } from '@capacitor/core';
import type { CapacitorMIDIDevicePlugin, DeviceOptions, SendMIDIMessageOptions } from './definitions';
export declare class CapacitorMIDIDeviceWeb extends WebPlugin implements CapacitorMIDIDevicePlugin {
    private wmh;
    listMIDIDevices(): Promise<{
        value: string[];
    }>;
    openDevice(options: DeviceOptions): Promise<void>;
    sendMIDIMessage(options: SendMIDIMessageOptions): Promise<void>;
    initConnectionListener(): Promise<void>;
}
