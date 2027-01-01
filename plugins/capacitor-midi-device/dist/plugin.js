var capacitorCapacitorMIDIDevice = (function (exports, core, webmidi) {
    'use strict';

    exports.MidiMessageType = void 0;
    (function (MidiMessageType) {
        MidiMessageType["SystemMessage"] = "SystemMessage";
        MidiMessageType["NoteOff"] = "NoteOff";
        MidiMessageType["NoteOn"] = "NoteOn";
        MidiMessageType["PolyAftertouch"] = "PolyAftertouch";
        MidiMessageType["ControlChange"] = "ControlChange";
        MidiMessageType["ProgramChange"] = "ProgramChange";
        MidiMessageType["ChannelAftertouch"] = "ChannelAftertouch";
        MidiMessageType["PitchBend"] = "PitchBend";
    })(exports.MidiMessageType || (exports.MidiMessageType = {}));

    const CapacitorMIDIDevice = core.registerPlugin('CapacitorMIDIDevice', {
        web: () => Promise.resolve().then(function () { return web; }).then(m => new m.CapacitorMIDIDeviceWeb()),
    });

    class WebMIDIHandler {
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
                    this.midi = await webmidi.WebMidi.enable();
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

    class CapacitorMIDIDeviceWeb extends core.WebPlugin {
        constructor() {
            super(...arguments);
            this.wmh = WebMIDIHandler.instance;
        }
        async listMIDIDevices() {
            const wmh = WebMIDIHandler.instance;
            await wmh.initWebMidi();
            return wmh.getInputsAndOutputs();
        }
        async openDevice(options) {
            const wmh = WebMIDIHandler.instance;
            await wmh.initWebMidi();
            const callback = (ret) => {
                var _a;
                const data = Array.isArray(ret.data)
                    ? ret.data
                    : Array.from((_a = ret.data) !== null && _a !== void 0 ? _a : []);
                const statusByte = data.length > 0 ? data[0] : 0;
                const status = statusByte & 0xF0;
                const channel = (statusByte & 0x0F) + 1;
                const velocity = data.length > 2 ? data[2] : 0;
                let msgType = exports.MidiMessageType.SystemMessage;
                if (status === 0x80 || (status === 0x90 && velocity === 0)) {
                    msgType = exports.MidiMessageType.NoteOff;
                }
                else if (status === 0x90) {
                    msgType = exports.MidiMessageType.NoteOn;
                }
                else if (status === 0xA0) {
                    msgType = exports.MidiMessageType.PolyAftertouch;
                }
                else if (status === 0xB0) {
                    msgType = exports.MidiMessageType.ControlChange;
                }
                else if (status === 0xC0) {
                    msgType = exports.MidiMessageType.ProgramChange;
                }
                else if (status === 0xD0) {
                    msgType = exports.MidiMessageType.ChannelAftertouch;
                }
                else if (status === 0xE0) {
                    msgType = exports.MidiMessageType.PitchBend;
                }
                const msg = {
                    type: msgType,
                    data,
                    channel,
                };
                if (data.length > 1) {
                    const data1 = data[1];
                    if (msgType === exports.MidiMessageType.ControlChange) {
                        msg.controller = data1;
                    }
                    else if (msgType === exports.MidiMessageType.ProgramChange) {
                        msg.program = data1;
                    }
                    else if (msgType === exports.MidiMessageType.ChannelAftertouch) {
                        msg.pressure = data1;
                    }
                    else {
                        msg.note = data1;
                    }
                }
                if (data.length > 2) {
                    const data2 = data[2];
                    if (msgType === exports.MidiMessageType.ControlChange) {
                        msg.value = data2;
                    }
                    else if (msgType === exports.MidiMessageType.PolyAftertouch) {
                        msg.pressure = data2;
                    }
                    else {
                        msg.velocity = data2;
                    }
                }
                if (msgType === exports.MidiMessageType.PitchBend && data.length > 2) {
                    const lsb = data[1] & 0x7F;
                    const msb = data[2] & 0x7F;
                    msg.pitchBend = ((msb << 7) | lsb) - 8192;
                }
                this.notifyListeners('MIDI_MSG_EVENT', msg);
            };
            this.wmh.addDeviceListener(options.deviceNumber, callback);
            console.log("MIDIPlugin", "Device opened: " + options.deviceNumber);
        }
        async sendMIDIMessage(options) {
            const wmh = WebMIDIHandler.instance;
            await wmh.initWebMidi();
            wmh.sendMIDIMessage(options.data, options.deviceNumber);
        }
        async initConnectionListener() {
            const wmh = WebMIDIHandler.instance;
            await wmh.initWebMidi();
            const callback = (devices) => {
                this.notifyListeners('MIDI_CON_EVENT', devices);
            };
            this.wmh.addConnectionListener(callback);
        }
    }

    var web = /*#__PURE__*/Object.freeze({
        __proto__: null,
        CapacitorMIDIDeviceWeb: CapacitorMIDIDeviceWeb
    });

    exports.CapacitorMIDIDevice = CapacitorMIDIDevice;

    return exports;

})({}, capacitorExports, webmidi);
//# sourceMappingURL=plugin.js.map
