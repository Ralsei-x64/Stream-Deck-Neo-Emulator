"use strict";

const keys = document.getElementById("keys");
for (let i = 0; i < 8; i++) {
    const button = document.createElement("button");
    button.className = "key";
    button.type = "button";
    button.dataset.slot = String(i);
    const number = String(i + 1);
    button.title = "Key " + number + " (press " + number + ")";
    button.setAttribute("aria-label", "Key " + number);
    button.setAttribute("aria-keyshortcuts", number);
    button.disabled = true;
    const display = document.createElement("canvas");
    display.width = display.height = 96;
    button.append(display);
    keys.append(button);
}
const buttons = [...document.querySelectorAll("[data-slot]")];
const connection = document.getElementById("connection");
const status = document.querySelector('[role="status"]');
const scratch = document.createElement("canvas");
const sampler = scratch.getContext("2d", { willReadFrequently: true });

// The physical side sensors use the mean RGB of their assigned image.
function touchColor(image) {
    scratch.width = image.naturalWidth;
    scratch.height = image.naturalHeight;
    sampler.drawImage(image, 0, 0);
    const { data } = sampler.getImageData(0, 0, scratch.width, scratch.height);
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; }
    const count = data.length / 4;
    return "rgb(" + [r, g, b].map(sum => Math.floor(sum / count)).join(",") + ")";
}

// Keep the last complete image visible while decoding the next. At most one
// pending frame per display is retained when a tab cannot keep up.
function display(canvas, sensor = false) {
    const ctx = canvas.getContext("2d");
    let latest = null, busy = false, generation = 0;
    return async function update(src) {
        latest = src;
        if (!src) {
            generation++;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            return;
        }
        if (busy) return;
        busy = true;
        try {
            while (latest) {
                const current = generation;
                const image = new Image();
                image.src = latest;
                latest = null;
                try { await image.decode(); } catch { continue; }
                if (generation !== current) continue;
                if (sensor) {
                    ctx.fillStyle = touchColor(image);
                    ctx.fillRect(0, 0, 1, 1);
                } else ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
            }
        } finally { busy = false; }
    };
}
const screens = buttons.map((button, i) => display(button.querySelector("canvas"), i >= 8));
const infobar = display(document.getElementById("infobar"));
const pixels = document.querySelectorAll(".deck canvas");
let stream, viewer, online = false, pending = Promise.resolve();
const held = buttons.map(() => new Set());

const statusText = {
    connecting: "Connecting to Sonic…",
    connected: "Connected to Sonic",
    reconnecting: "Reconnecting to Sonic…",
    disconnected: "Disconnected",
};
function setStatus(state) {
    if (online && state !== "connected") clearHeldKeys();
    online = state === "connected";
    document.body.dataset.state = state;
    if (status.textContent !== statusText[state]) status.textContent = statusText[state];
    for (const button of buttons) button.disabled = !online;
    connection.textContent = state === "disconnected" ? "Connect" : "Disconnect";
}
function brightness(value) {
    for (const canvas of pixels) canvas.style.filter = "brightness(" + value / 100 + ")";
}
function press(slot, source, down) {
    const sources = held[slot];
    if (!viewer || !online || sources.has(source) === down) return;
    const wasDown = sources.size > 0;
    if (down) sources.add(source);
    else sources.delete(source);
    if (wasDown === (sources.size > 0)) return;
    buttons[slot].classList.toggle("pressed", down);
    const id = viewer;
    pending = pending.then(async () => {
        if (id !== viewer) return;
        const result = await fetch("input/" + id + "/" + slot + "/" + (down ? "down" : "up"), { method: "POST" });
        if (!result.ok) throw new Error("Input connection lost");
    }).catch(() => {
        if (id === viewer) connect();
    });
}
function releaseAll() {
    held.forEach((sources, slot) => { for (const source of sources) press(slot, source, false); });
}
function clearHeldKeys() {
    keySlots.clear();
    held.forEach((sources, i) => { sources.clear(); buttons[i].classList.remove("pressed"); });
}
function disconnect() {
    stream?.close();
    stream = null;
    viewer = null;
    setStatus("disconnected");
    for (const draw of [...screens, infobar]) draw(null);
}
function connect() {
    disconnect();
    setStatus("connecting");
    const source = new EventSource("events");
    stream = source;
    source.onerror = () => {
        if (source !== stream) return;
        viewer = null;
        setStatus("reconnecting");
    };
    source.onmessage = ({ data }) => {
        if (source !== stream) return;
        const message = JSON.parse(data);
        if (message.viewer) viewer = message.viewer;
        if (message.state) {
            const state = message.state;
            setStatus(state.connected ? "connected" : "connecting");
            state.keys.forEach((image, i) => screens[i](image));
            infobar(state.infobar);
            brightness(state.brightness);
        } else if ("infobar" in message) infobar(message.infobar);
        else if ("position" in message) screens[message.position](message.image);
        else if ("brightness" in message) brightness(message.brightness);
    };
}
for (const button of buttons) {
    const slot = Number(button.dataset.slot);
    button.onpointerdown = e => {
        if (e.button !== 0) return;
        button.setPointerCapture(e.pointerId);
        press(slot, e.pointerId, true);
    };
    button.onpointerup = button.onpointercancel = button.onlostpointercapture = e => press(slot, e.pointerId, false);
    button.onclick = e => {
        if (e.detail === 0) { press(slot, "activation", true); press(slot, "activation", false); }
    };
}
const shortcuts = new Map([["ArrowLeft", 8], ["ArrowRight", 9]]);
for (let i = 0; i < 8; i++) shortcuts.set("Digit" + (i + 1), i);
const keySlots = new Map();
window.addEventListener("keydown", e => {
    if (e.metaKey || e.ctrlKey || e.altKey || !online) return;
    let slot = shortcuts.get(e.code);
    if (slot === undefined && ["Space", "Enter"].includes(e.code) && e.target.matches?.("[data-slot]")) slot = Number(e.target.dataset.slot);
    if (slot === undefined) return;
    e.preventDefault();
    if (!e.repeat) { keySlots.set(e.code, slot); press(slot, e.code, true); }
});
window.addEventListener("keyup", e => {
    if (!keySlots.has(e.code)) return;
    e.preventDefault();
    press(keySlots.get(e.code), e.code, false);
    keySlots.delete(e.code);
});
window.addEventListener("blur", () => { releaseAll(); keySlots.clear(); });
window.addEventListener("pagehide", disconnect);
window.addEventListener("pageshow", e => { if (e.persisted) connect(); });
connection.onclick = () => stream ? disconnect() : connect();
connect();
