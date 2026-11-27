"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { Neo, device } = require("../dev.clocky.emulator.sdPlugin/device");
const { createBridge } = require("../dev.clocky.emulator.sdPlugin/plugin");

test("Neo images, touch lights, brightness and clears are scoped to its device", () => {
    const changes = [], events = [];
    const neo = new Neo(event => events.push(event), change => changes.push(change));
    neo.attach();
    assert.deepEqual(events, [{ event: "registerDevice", payload: device }]);
    assert.deepEqual([device.rows, device.columns, device.touchpoints, device.infobars, device.type], [2, 4, 2, 1, 9]);
    const image = "data:image/jpeg;base64,abc";
    function paint(controller, position, target = device.id, value = image) {
        neo.receive({ event: "setImage", device: target, controller, position, image: value });
    }
    paint("Keypad", 0, "sd-physical");
    paint("Encoder", 0);
    paint("Keypad", 10);
    assert.equal(changes.length, 0);
    for (let i = 0; i < 10; i++) paint("Keypad", i);
    paint("Infobar", 0);
    neo.receive({ event: "setBrightness", device: device.id, brightness: 35 });
    assert.equal(neo.infobar, image);
    assert.deepEqual(neo.keys, Array(10).fill(image));
    assert.equal(neo.brightness, 35);
    paint("Keypad", 8, device.id, null);
    assert.equal(neo.keys[8], null);
    assert.equal(neo.keys[9], image);
    neo.receive({ event: "setImage", device: device.id, controller: null, position: null, image: null });
    assert.deepEqual(neo.keys, Array(10).fill(null));
    assert.equal(neo.infobar, null);
    assert.equal(neo.brightness, 35);
});

async function view(url) {
    const abort = new AbortController();
    const response = await fetch(url + "events", { signal: abort.signal });
    const chunks = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return {
        close() { abort.abort(); },
        async read() {
            while (!buffer.includes("\n\n")) {
                const { done, value } = await chunks.read();
                assert.ok(!done, "SSE closed early");
                buffer += value;
            }
            const end = buffer.indexOf("\n\n");
            const data = JSON.parse(buffer.slice(6, end));
            buffer = buffer.slice(end + 2);
            return data;
        },
    };
}

test("panel connects two viewers, routes holds once and releases keys on disconnect", { timeout: 8000 }, async t => {
    const sent = [];
    const bridge = createBridge(event => {
        sent.push(event);
        if (event.event === "registerDevice") queueMicrotask(() =>
            bridge.neo.receive({ event: "deviceDidConnect", device: device.id }));
    });
    const url = await bridge.listen();
    t.after(() => bridge.close());
    const origin = new URL(url).origin;
    assert.equal((await fetch(origin)).status, 404);
    assert.equal((await fetch(url)).status, 200);
    const a = await view(url);
    const idA = (await a.read()).viewer;
    assert.equal((await a.read()).state.connected, true);
    const b = await view(url);
    const hello = await b.read();
    assert.equal(hello.state.connected, true);
    const idB = hello.viewer;
    const input = (id, slot, edge, from = origin) => fetch(url + "input/" + id + "/" + slot + "/" + edge, {
        method: "POST", headers: { Origin: from },
    }).then(r => r.status);
    assert.equal(await input(idA, 8, "down", "https://example.invalid"), 403);
    assert.equal(await input("someone-else", 8, "down"), 404);
    assert.equal(await input(idA, 8, "down"), 204);
    assert.equal(await input(idB, 8, "down"), 204);
    assert.equal(await input(idA, 8, "down"), 204);
    a.close();
    await input(idB, 9, "down");
    await input(idB, 9, "up");
    b.close();
    for (let n = 0; n < 60 && !sent.some(e => e.event === "deregisterDevice"); n++) await delay(25);
    assert.deepEqual(sent.map(e => [e.event, e.payload.position]), [
        ["registerDevice", undefined], ["keyDown", 8], ["keyDown", 9], ["keyUp", 9], ["keyUp", 8], ["deregisterDevice", undefined],
    ]);
    assert.ok(sent.slice(1,-1).every(e => e.payload.device === device.id));
    const reopened = await view(url);
    assert.equal((await reopened.read()).state.infobar, null);
    assert.equal((await reopened.read()).state.connected, true);
    reopened.close();
});
