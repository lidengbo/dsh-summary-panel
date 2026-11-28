/**
 * Question extraction — the engine behind `/list`.
 *
 * Rules match the `list-questions` skill: a real question is something that
 * still reads as "I want to know X" when taken out of the conversation.
 * Slash commands, confirmations and injected system blocks are not questions.
 *
 * Host-agnostic: pure functions over decoded session events.
 */

/** Messages whose text was injected by the runtime, not typed by the user. */
const INJECTED_SOURCE = new Set([
	'agent-instructions',
	'runtime-context',
	'skill-catalog',
	'time-context',
	'user-approval',
	'goal',
	'goal-round'
]);

/** A bare confirmation carries no question, whatever its length. */
const CONFIRMATION = /^(对|好|好的|可以|行|嗯|嗯嗯|是|是的|ok|okay|yes|yep|没错|收到)[。.!！~～…]*$/iu;

/** Slash commands themselves are never listed as questions. */
const COMMAND_ONLY = /^\/[a-z][\w-]*(\s|$)/iu;

/** System blocks that occasionally arrive through the user channel. */
const SYSTEM_BLOCK = /^\s*<(system-reminder|hindsight_pages|hindsight_page_refresh|goal_round|goal_blocked)>/iu;

function textOf(content) {
	const parts = Array.isArray(content) ? content : [];
	let text = '';
	let images = 0;
	for (const part of parts) {
		if (part === null || typeof part !== 'object') continue;
		if (part.type === 'text' && typeof part.text === 'string') text += part.text;
		if (part.type === 'image') images += 1;
	}
	return { text, images };
}

function isQueuedPrompt(event) {
	return event?.type === 'user/message' && event?.data?.source?.kind === undefined;
}

/** Every user-typed message in one session, in order. */
export function userMessages(events) {
	const output = [];
	for (const event of events) {
		if (event?.type !== 'user/message') continue;
		const kind = event?.data?.source?.kind;
		if (kind !== undefined && INJECTED_SOURCE.has(kind)) continue;
		if (kind !== undefined && kind.startsWith('plugin:')) continue;
		const { text, images } = textOf(event?.data?.content);
		const trimmed = text.trim();
		if (trimmed === '') continue;
		if (SYSTEM_BLOCK.test(trimmed)) continue;
		output.push({
			seq: event.seq,
			time: event.time,
			text: trimmed,
			images,
			queued: isQueuedPrompt(event)
		});
	}
	return output;
}

/** Text of every assistant reply between two sequence numbers. */
function assistantTextBetween(events, afterSeq, beforeSeq) {
	const chunks = [];
	for (const event of events) {
		if (event?.type !== 'assistant/message') continue;
		if (typeof event.seq === 'number') {
			if (event.seq <= afterSeq) continue;
			if (beforeSeq !== undefined && event.seq >= beforeSeq) continue;
		}
		const { text } = textOf(event?.data?.message?.content);
		if (text.trim() !== '') chunks.push(text);
	}
	return chunks.join('\n\n');
}

/** True when the message still reads as a question out of context. */
export function looksLikeQuestion(text) {
	const trimmed = text.replace(/^>\s?/gmu, '').trim();
	if (trimmed === '') return false;
	if (CONFIRMATION.test(trimmed)) return false;
	if (COMMAND_ONLY.test(trimmed)) return false;
	return true;
}

/**
 * The numbered question list.
 *
 * @returns {{no:number, seq:number, time:number|undefined, question:string,
 *            answer:string, answerChars:number, images:number}[]}
 */
export function extractQuestions(events, options = {}) {
	const messages = userMessages(events);
	const questions = [];
	for (let index = 0; index < messages.length; index += 1) {
		const current = messages[index];
		if (options.keepAll !== true && !looksLikeQuestion(current.text)) continue;
		const nextSeq = index + 1 < messages.length ? messages[index + 1].seq : undefined;
		const answer = assistantTextBetween(events, current.seq, nextSeq);
		questions.push({
			no: questions.length + 1,
			seq: current.seq,
			time: current.time,
			question: current.text,
			answer,
			answerChars: answer.length,
			images: current.images
		});
	}
	return questions;
}

/** One-line preview used by the UI and by `list --table`. */
export function preview(text, limit = 30) {
	const flat = text.replace(/\s+/gu, ' ').trim();
	return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
}
