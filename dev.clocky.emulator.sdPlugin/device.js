"use strict";

const device = Object.freeze({
    id: "ne-clocky-neo", name: "Stream Deck Neo Emulator", type: 9,
    rows: 2, columns: 4, encoders: 0, touchpoints: 2, infobars: 1,
});
const keyCount = device.rows * device.columns + device.touchpoints;

class Neo {
    constructor(send, notify) {
        this.send = send;
        this.notify = notify;
        this.holders = Array.from({ length: keyCount }, () => new Set());
        this.connected = false;
        this.clear();
    }

    clear() {
        this.keys = Array(keyCount).fill(null);
        this.infobar = null;
        this.brightness = 100;
    }

    snapshot() {
        return { connected: this.connected, keys: this.keys, infobar: this.infobar, brightness: this.brightness };
    }

    attach() {
        this.clear();
        this.send({ event: "registerDevice", payload: device });
    }

    detach() {
        for (const [position, owners] of this.holders.entries()) {
            for (const owner of owners) this.input(owner, position, false);
        }
        this.send({ event: "deregisterDevice", payload: device.id });
        this.connected = false;
        this.clear();
    }

    input(owner, position, down) {
        const owners = this.holders[position];
        if (!this.connected || !owners || owners.has(owner) === down) return;
        const wasDown = owners.size > 0;
        if (down) owners.add(owner);
        else owners.delete(owner);
        if (wasDown !== (owners.size > 0)) {
            this.send({ event: down ? "keyDown" : "keyUp", payload: { device: device.id, position } });
        }
    }

    release(owner) {
        for (let i = 0; i < keyCount; i++) this.input(owner, i, false);
    }

    receive(message) {
        if (message.device !== device.id) return;
        const { event, controller, position, image } = message;
        if (event === "deviceDidConnect" || event === "deviceDidDisconnect") {
            this.connected = event === "deviceDidConnect";
            if (!this.connected) {
                this.clear();
                for (const owners of this.holders) owners.clear();
            }
            this.notify({ state: this.snapshot() });
        } else if (event === "setBrightness" && Number.isInteger(message.brightness)) {
            this.brightness = Math.max(0, Math.min(100, message.brightness));
            this.notify({ brightness: this.brightness });
        } else if (event === "setImage") {
            if (controller == null && position == null && image == null) {
                this.keys.fill(null);
                this.infobar = null;
                this.notify({ state: this.snapshot() });
                return;
            }
            if (image !== null && (typeof image !== "string" || !image.startsWith("data:image/"))) return;
            if (controller === "Keypad" && Number.isInteger(position) && position >= 0 && position < keyCount) {
                if (this.keys[position] === image) return;
                this.keys[position] = image;
                this.notify({ position, image });
            } else if (controller === "Infobar" && position === 0 && this.infobar !== image) {
                this.infobar = image;
                this.notify({ infobar: image });
            }
        }
    }
}

module.exports = { Neo, device, keyCount };
