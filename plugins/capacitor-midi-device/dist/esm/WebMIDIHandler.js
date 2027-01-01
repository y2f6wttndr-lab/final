import { WebMidi } from "webmidi";
export class WebMIDIHandler {
    constructor() {
        this.midi = null;
        if (WebMIDIHandler._instance)
            throw new Error("Use WebMIDIHandler.instance instead of new.");
        WebMIDIHandler._instance = this;
    }
    static get instance() {
        var _a;
        return (_a = WebMIDIHandler._instance) !== null && _a !== void 0 ? _a : (WebMIDIHandler._instance = new WebMIDIHandler());
    }
    async initWebMidi() {
        if (!this.midi) {
            try {
                this.midi = await WebMidi.enable();
            }
            catch (e) {
                console.error("WebMidi initialization failed", e);
                throw e;
            }
        }
    }
    addDeviceListener(deviceNo, callback) {
        if (!this.midi) {
            console.error("WebMidi not initialized!");
            return;
        }
        if (this.midi.inputs && this.midi.inputs.length > 0 && deviceNo < this.midi.inputs.length) {
            const device = this.midi.inputs[deviceNo];
            this.activeDeviceNo = deviceNo;
            // prevent multiple event listener subscriptions
            this.midi.inputs.forEach((d) => {
                d.removeListener("midimessage");
            });
            device.addListener("midimessage", (e) => {
                callback(e);
            });
        }
        else {
            console.error("Could not open device");
        }
    }
    sendMIDIMessage(data, deviceNo) {
        if (!this.midi) {
            console.error("WebMidi not initialized!");
            return;
        }
        const targetDeviceNo = deviceNo !== null && deviceNo !== void 0 ? deviceNo : this.activeDeviceNo;
        if (targetDeviceNo === undefined || targetDeviceNo < 0 || targetDeviceNo >= this.midi.outputs.length) {
            console.error("No valid output device selected");
            return;
        }
        if (!Array.isArray(data) || data.length === 0) {
            console.error("MIDI message data cannot be empty");
            return;
        }
        const sanitizedData = data.map((byte) => Math.max(0, Math.min(255, Math.floor(byte))));
        this.midi.outputs[targetDeviceNo].send(sanitizedData);
    }
    getInputsAndOutputs() {
        if (!this.midi) {
            console.error("WebMidi not initialized!");
            return { value: [] };
        }
        const devices = [];
        for (const entry of this.midi.inputs) {
            if ((entry === null || entry === void 0 ? void 0 : entry.type) && entry.type == "input") {
                devices.push((entry.name) ? entry.name : "Unknown Device");
            }
        }
        return { value: devices };
    }
    addConnectionListener(callback) {
        if (!this.midi) {
            console.error("WebMidi not initialized!");
            return;
        }
        this.midi.removeListener("connected");
        this.midi.removeListener("disconnected");
        this.midi.addListener("connected", () => {
            callback(this.getInputsAndOutputs());
        });
        this.midi.addListener("disconnected", () => {
            callback(this.getInputsAndOutputs());
        });
    }
}
//# sourceMappingURL=WebMIDIHandler.js.map