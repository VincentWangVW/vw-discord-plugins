const { test } = require("node:test");
const assert = require("node:assert/strict");
const Plugin = require("../EditedGaslighter.plugin.js");

const channelId = "100000000000000001";
const userId = "100000000000000002";

function fixture(t, patch) {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
    const messages = new Map();
    const calls = [];
    const listeners = new Map();
    const saved = new Map();
    let currentUser = { id: userId };
    const http = {
        get() {},
        async patch(options) {
            calls.push(options);
            return patch?.() || { status: 200 };
        }
    };
    global.BdApi = {
        Data: { load: (_plugin, key) => saved.get(key), save: (_plugin, key, value) => saved.set(key, value) },
        Webpack: {
            getStore: name => name === "UserStore" ? { getCurrentUser: () => currentUser }
                : { getMessage: (_channelId, id) => messages.get(id) },
            getByKeys: () => ({
                subscribe: (type, callback) => listeners.set(type, callback),
                unsubscribe: type => listeners.delete(type), dispatch() {}
            }),
            getBySource: () => ({ http })
        }
    };
    const plugin = new Plugin();
    plugin.start();
    t.after(() => plugin.stop());
    const send = (number, overrides = {}, event = {}) => {
        const id = `${100000000000000000n + BigInt(number)}`;
        const message = { id, channel_id: channelId, author: { id: userId }, type: 0, content: "sounds good", ...overrides };
        messages.set(id, message);
        listeners.get("MESSAGE_CREATE")({ message, ...event });
        return message;
    };
    return { plugin, listeners, calls, messages, send, logOut: () => { currentUser = null; } };
}

test("adds edited tags by default and preserves an explicit opt-out across reloads", t => {
    const f = fixture(t);
    assert.equal(f.plugin.enabled, true);
    f.plugin.setEnabled(false);
    f.plugin.stop();
    f.plugin.start();
    assert.equal(f.plugin.enabled, false);
    f.send(101);
    t.mock.timers.tick(0);
    assert.equal(f.calls.length, 0);
});

test("a confirmed own message is invisibly edited once on the next event-loop turn", t => {
    const f = fixture(t);
    const message = f.send(101);
    f.send(101);
    assert.equal(f.calls.length, 0);
    t.mock.timers.tick(0);
    assert.deepEqual(f.calls[0].body, { content: "sounds good\u200b" });
    assert.equal(f.calls[0].url, `/channels/${channelId}/messages/${message.id}`);
    assert.equal(f.calls.length, 1);
});

test("briefly waits for Discord's message store when confirmation comes first", t => {
    const f = fixture(t);
    const message = f.send(101);
    f.messages.delete(message.id);
    t.mock.timers.tick(0);
    assert.equal(f.calls.length, 0);
    f.messages.set(message.id, message);
    t.mock.timers.tick(25);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.content, "sounds good\u200b");
});

test("only a burst waits for the 500 ms spacing between edits", async t => {
    const f = fixture(t);
    f.send(101);
    f.send(102);
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    t.mock.timers.tick(499);
    assert.equal(f.calls.length, 1);
    t.mock.timers.tick(1);
    assert.equal(f.calls.length, 2);
});

test("optimistic, incoming, manually edited, deleted, and cancelled messages are skipped", async t => {
    const f = fixture(t);
    f.send(101, {}, { optimistic: true });
    f.send(102, { author: { id: "someone-else" } });
    f.send(103, { content: "hello @everyone" });
    const edited = f.send(104);
    edited.content = "new text";
    f.messages.delete(f.send(105).id);
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(250);
    assert.equal(f.calls.length, 0);
    f.send(106);
    f.plugin.setEnabled(false);
    t.mock.timers.tick(0);
    assert.equal(f.calls.length, 0);
});

test("rate limiting drops queued messages and blocks new ones until the deadline", async t => {
    const f = fixture(t, () => ({ status: 429, body: '{"retry_after":3}' }));
    f.send(101);
    f.send(102);
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.plugin.pending.size, 0);
    f.send(103);
    assert.equal(f.plugin.pending.size, 0);
    t.mock.timers.tick(3000);
    f.send(104);
    t.mock.timers.tick(0);
    assert.equal(f.calls.length, 2);
});

test("a logout before the timer cancels the pending edit", t => {
    const f = fixture(t);
    f.send(101);
    f.logOut();
    t.mock.timers.tick(0);
    assert.equal(f.calls.length, 0);
});

test("an exhausted bucket on a successful edit drops later pending edits", async t => {
    const f = fixture(t, () => ({ status: 200, headers: {
        "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "2.25"
    } }));
    f.send(101);
    f.send(102);
    t.mock.timers.tick(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    assert.equal(f.plugin.pending.size, 0);
    assert.equal(f.plugin.cooldownUntil, 3250);
});
