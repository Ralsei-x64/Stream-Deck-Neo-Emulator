"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { Neo, keyCount } = require("./device");

function createBridge(send) {
    const base = "/" + randomBytes(24).toString("hex") + "/";
    const viewers = new Map();
    const files = new Map([
        ["", ["index.html", "text/html; charset=utf-8"]],
        ["panel.css", ["panel.css", "text/css"]],
        ["panel.js", ["panel.js", "text/javascript"]],
        ["icon.svg", ["icon.svg", "image/svg+xml"]],
    ].map(([route, [file, mime]]) => [route, { bytes: fs.readFileSync(path.join(__dirname, file)), mime }]));
    let origin, attached = false, detachTimer;

    function write(viewer, data) {
        viewer.blocked = !viewer.response.write("data: " + JSON.stringify(data) + "\n\n");
    }
    const neo = new Neo(send, change => {
        for (const viewer of viewers.values()) {
            if (viewer.blocked) viewer.missed = true;
            else write(viewer, change);
        }
    });
    function detach() {
        clearTimeout(detachTimer);
        if (attached) neo.detach();
        attached = false;
    }
    function subscribe(response) {
        clearTimeout(detachTimer);
        const id = randomUUID();
        const viewer = { response, blocked: false, missed: false };
        viewers.set(id, viewer);
        response.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
        write(viewer, { viewer: id, state: neo.snapshot() });
        // Coalesce missed frames into one current snapshot when a slow tab catches up.
        response.on("drain", () => {
            viewer.blocked = false;
            if (viewer.missed) {
                viewer.missed = false;
                write(viewer, { state: neo.snapshot() });
            }
        });
        response.on("close", () => {
            neo.release(id);
            viewers.delete(id);
            if (viewers.size === 0 && attached) detachTimer = setTimeout(detach, 500);
        });
        if (!attached) {
            attached = true;
            neo.attach();
        }
    }

    const server = http.createServer((request, response) => {
        function finish(code, bytes) {
            response.writeHead(code);
            response.end(bytes);
        }
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Referrer-Policy", "no-referrer");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        if ("http://" + request.headers.host !== origin || !request.url.startsWith(base)) return finish(404);
        if (request.headers.origin && request.headers.origin !== origin) return finish(403);
        const route = request.url.slice(base.length);
        if (request.method === "GET") {
            if (route === "events") return subscribe(response);
            const file = files.get(route);
            if (!file) return finish(404);
            response.setHeader("Content-Type", file.mime);
            return finish(200, file.bytes);
        }
        if (request.method !== "POST" || request.headers.origin !== origin) return finish(403);
        const match = /^input\/([0-9a-f-]+)\/(\d)\/(down|up)$/.exec(route);
        if (!match || !viewers.has(match[1]) || Number(match[2]) >= keyCount) return finish(404);
        if (!neo.connected) return finish(409);
        neo.input(match[1], Number(match[2]), match[3] === "down");
        finish(204);
    });

    return {
        neo,
        async listen() {
            await new Promise((resolve, reject) => {
                server.once("error", reject);
                server.listen(0, "127.0.0.1", resolve);
            });
            origin = "http://127.0.0.1:" + server.address().port;
            return origin + base;
        },
        close() {
            detach();
            for (const viewer of viewers.values()) viewer.response.end();
            server.close();
            server.closeAllConnections();
        },
    };
}

async function run(args) {
    const option = name => {
        const index = args.indexOf(name);
        return index >= 0 ? args[index + 1] : undefined;
    };
    const port = Number(option("-port")), uuid = option("-pluginUUID");
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !uuid || option("-registerEvent") !== "registerPlugin") {
        throw new Error("Install Neo Emulator in OpenDeck Sonic and open its settings.");
    }
    const socket = new WebSocket("ws://127.0.0.1:" + port);
    function send(event) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
    }
    const bridge = createBridge(send);
    const ready = bridge.listen();
    socket.onopen = () => send({ event: "registerPlugin", uuid });
    socket.onmessage = async ({ data }) => {
        const message = JSON.parse(data);
        if (message.event === "showSettingsInterface") send({ event: "openUrl", payload: { url: await ready } });
        else bridge.neo.receive(message);
    };
    socket.onclose = () => bridge.close();
    socket.onerror = () => console.error("Lost the connection to OpenDeck Sonic.");
    function stop() {
        bridge.close();
        socket.close();
    }
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    console.log("Neo Emulator panel:", await ready);
}

if (require.main === module) run(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1); });
module.exports = { createBridge };
