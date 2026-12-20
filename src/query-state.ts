import type { AssistantMessage, AssistantMessageEventStream, Context, Model } from "@oh-my-pi/pi-ai";
import { promptContent, type PromptContent } from "./convert.js";
import type { BridgeSession } from "./bridge-session.js";
import type { McpResult } from "./extract-tool-results.js";

export interface PendingToolCall {
	toolName: string;
	resolve: (result: McpResult) => void;
}

export class QueryContext {
	// Query-scoped (fully isolated per query)
	constructor(readonly session: BridgeSession, public cursor: number, readonly sideRequest: boolean) {}

	currentPiStream: AssistantMessageEventStream | null = null;
	pendingToolCalls = new Map<string, PendingToolCall>();
	pendingResults = new Map<string, McpResult>();
	turnToolCallIds: string[] = [];
	nextHandlerIdx = 0;
	deferredUserMessages: PromptContent[] = [];

	recordToolTurn(messages: Context["messages"], lastAssistant: number): void {
		// Side conversations replay just the question and answer, not the
		// intermediate tools. Their cursor must stay at the original prompt.
		if (!this.sideRequest) this.cursor = messages.length;
		for (let i = lastAssistant + 1; i < messages.length; i++) {
			const prompt = promptContent(messages[i]);
			if (prompt) this.deferredUserMessages.push(prompt);
		}
	}

	// Per-turn (reset together)
	turnOutput: AssistantMessage | null = null;
	turnStarted = false;
	turnSawStreamEvent = false;
	turnSawToolCall = false;

	get turnBlocks(): Array<any> {
		if (!this.turnOutput) throw new Error("turnBlocks accessed before resetTurnState");
		return this.turnOutput.content;
	}

	resetTurnState(model: Model<any>): void {
		this.turnOutput = {
			role: "assistant", content: [],
			api: model.api, provider: model.provider, model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop", timestamp: Date.now(),
		};
		this.turnStarted = false;
		this.turnSawStreamEvent = false;
		this.turnSawToolCall = false;
		// turnToolCallIds and nextHandlerIdx are NOT reset — they persist across
		// tool-result delivery callbacks within the same assistant message.
	}
}

export function contextForToolResults(
	queries: Set<QueryContext>, session: BridgeSession, results: McpResult[],
): QueryContext | undefined {
	for (const query of queries) {
		// A side request can copy a parent's entire tool turn, including IDs.
		// Only a suspended stream in the same session can accept delivery.
		if (query.currentPiStream) continue;
		if (query.session !== session && (query.session.id || session.id)) continue;
		for (const { toolCallId: id } of results) {
			if (id && (query.pendingToolCalls.has(id) || query.turnToolCallIds.includes(id))) return query;
		}
	}
}
