export declare class WebMIDIHandler {
    private static _instance?;
    private midi;
    private activeDeviceNo?;
    private constructor();
    static get instance(): WebMIDIHandler;
    initWebMidi(): Promise<void>;
    addDeviceListener(deviceNo: number, callback: (arg: any) => any): void;
    sendMIDIMessage(data: number[], deviceNo?: number): void;
    getInputsAndOutputs(): {
        value: string[];
    };
    addConnectionListener(callback: (devices: {
        value: string[];
    }) => any): void;
}
