import test from "node:test";
import assert from "node:assert/strict";

import { BridgeSession, bridgeSession, bridgeSessions } from "../src/bridge-session.ts";
import { convertPiMessages, promptContent } from "../src/convert.ts";
import { extractAllToolResults } from "../src/extract-tool-results.ts";
import { QueryContext, contextForToolResults } from "../src/query-state.ts";

test("each provider sessionId owns its Claude Code session", () => {
	const mainStates = new Map();
	const childStates = new Map();
	const main = bridgeSession("main", mainStates);
	const side = bridgeSession("main:side:1", mainStates);
	const child = bridgeSession("child", childStates);

	assert.equal(bridgeSession("main", mainStates), main);
	assert.notEqual(side, main);
	assert.notEqual(child, main);
	assert.deepEqual([...mainStates.keys()], ["claude-bridge:main", "claude-bridge:main:side:1"]);
	assert.deepEqual([...childStates.keys()], ["claude-bridge:child"]);

	main.state = { sessionId: "cc-main", cursor: 6, cwd: "/repo" };
	child.state = { sessionId: "cc-child", cursor: 2, cwd: "/repo" };
	assert.equal(side.state, null);
	assert.equal(bridgeSession("main", mainStates).state.cursor, 6);

	for (const session of [main, side, child]) session.close();
	assert.equal(bridgeSessions.size, 0);
});

test("releasing a side request drops only its own entry", () => {
	const states = new Map();
	const main = bridgeSession("main", states);
	const side = bridgeSession("main:side:1", states);
	side.state = { sessionId: "cc-side", cursor: 3, cwd: "/repo" };

	// OMP calls the hook on every entry with the finished side request's id.
	for (const state of states.values()) state.releaseSession?.("main:side:1");

	assert.deepEqual([...states.keys()], ["claude-bridge:main"]);
	assert.deepEqual([...bridgeSessions.keys()], ["main"]);
	assert.equal(side.state, null);
	assert.equal(bridgeSession("main", states), main);
	main.close();
});

test("AskClaude finds the provider's session by sessionId", () => {
	const states = new Map();
	const provider = bridgeSession("main", states);
	assert.equal(bridgeSession("main"), provider);
	provider.close();
});

test("closing a session forgets its state", () => {
	const states = new Map();
	const session = bridgeSession("closed", states);
	session.state = { sessionId: "cc", cursor: 0, cwd: "/repo" };
	session.close();
	assert.equal(session.state, null);
	assert.notEqual(bridgeSession("closed", states), session);
	bridgeSession("closed").close();
});

test("requests without a sessionId share nothing", () => {
	const states = new Map();
	assert.notEqual(bridgeSession(undefined, states), bridgeSession(undefined, states));
	assert.equal(states.size, 0);
});

test("a copied tool result cannot take over another session's waiting or resumed stream", () => {
	const main = new BridgeSession("main");
	const side = new BridgeSession("main:side:conversation:topic");
	const parent = new QueryContext(main, 1, false);
	parent.turnToolCallIds.push("read-1");
	const queries = new Set([parent]);
	const results = [{ toolCallId: "read-1", content: [] }];
	assert.equal(contextForToolResults(queries, side, results), undefined);
	assert.equal(contextForToolResults(queries, main, results), parent);
	parent.currentPiStream = {};
	assert.equal(contextForToolResults(queries, main, results), undefined);
	const child = new QueryContext(side, 4, true);
	child.turnToolCallIds.push("read-1");
	queries.add(child);
	assert.equal(contextForToolResults(queries, side, results), child);
});

test("a side tool round leaves the cursor at the question OMP replays on follow-up", () => {
	const question = [{ role: "developer", content: "side rules" }, { role: "user", content: "read the file" }];
	const messages = [...question, { role: "assistant", content: [] }, { role: "toolResult", toolCallId: "read-1", content: "42" }];
	const side = new QueryContext(new BridgeSession("side"), question.length, true);
	side.recordToolTurn(messages, 2);
	const replay = [...question, { role: "assistant", content: "42" }];
	assert.deepEqual(replay.slice(side.cursor), [{ role: "assistant", content: "42" }]);
});

test("developer job results reach both live prompts and rebuilt Claude history", () => {
	const notice = { role: "developer", content: [{ type: "text", text: "Job complete: 42" }] };
	assert.equal(promptContent(notice), "Job complete: 42");
	assert.deepEqual(convertPiMessages([notice]).anthropicMessages, [{ role: "user", content: notice.content }]);
});

test("tool delivery queues all intervening host notices and steers, not earlier prompts", () => {
	const messages = [
		{ role: "user", content: "start" },
		{ role: "assistant", content: [] },
		{ role: "developer", content: "job complete" },
		{ role: "toolResult", toolCallId: "read-1", content: "42" },
		{ role: "user", content: "now summarize" },
	];
	const query = new QueryContext(new BridgeSession("main"), 1, false);
	query.recordToolTurn(messages, extractAllToolResults(messages).stopIdx);
	assert.deepEqual(query.deferredUserMessages, ["job complete", "now summarize"]);
	assert.equal(query.cursor, messages.length);
});
