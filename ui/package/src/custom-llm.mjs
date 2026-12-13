/**
 * OpenAI-compatible client for panel-added providers.
 *
 * `background.mjs` only needs an object with `stream({provider, model, messages})`
 * that yields `{type:'text-delta', text}` chunks and ends with `{type:'finish'}`.
 * That is exactly what `createCustomLlm` returns, so the background task does not
 * care whether the model came from DSH's registry or from this file.
 *
 * Requests are non-streaming: the caller is a background job and only the final
 * text is written, so a single response is simpler and fails more legibly than
 * half-parsed SSE.
 */

/** `https://host/v1` or the full endpoint both work. */
export function chatURL(baseURL) {
	const base = String(baseURL ?? '').trim().replace(/\/+$/u, '');
	if (base === '') return '';
	return /\/chat\/completions$/u.test(base) ? base : base + '/chat/completions';
}

export function modelsURL(baseURL) {
	const base = String(baseURL ?? '').trim().replace(/\/+$/u, '');
	if (base === '') return '';
	if (/\/chat\/completions$/u.test(base)) return base.replace(/\/chat\/completions$/u, '/models');
	return /\/models$/u.test(base) ? base : base + '/models';
}

/** DSH block content -> plain chat messages. */
export function toApiMessages(messages) {
	return (Array.isArray(messages) ? messages : []).map((message) => {
		const content = message?.content;
		const text = typeof content === 'string'
			? content
			: Array.isArray(content)
				? content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n')
				: '';
		const images = Array.isArray(content)
			? content.filter((part) => part?.type === 'image' && typeof part.imageUrl === 'string').map((part) => ({ type: 'image_url', image_url: { url: part.imageUrl } }))
			: [];
		if (images.length === 0) return { role: message?.role ?? 'user', content: text };
		return { role: message?.role ?? 'user', content: [{ type: 'text', text }, ...images] };
	});
}

function headers(apiKey) {
	const result = { 'content-type': 'application/json' };
	if (typeof apiKey === 'string' && apiKey !== '') result.authorization = 'Bearer ' + apiKey;
	return result;
}

/** Ask one endpoint which models it serves, for the 刷新 button. */
export async function fetchRemoteModels(options) {
	const { baseURL, apiKey, fetchImpl = fetch } = options ?? {};
	const url = modelsURL(baseURL);
	if (url === '') throw new Error('API 地址为空');
	const response = await fetchImpl(url, { method: 'GET', headers: headers(apiKey) });
	if (response.ok === false) throw new Error('HTTP ' + response.status);
	const body = await response.json();
	const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
	return list
		.map((entry) => (typeof entry === 'string' ? { id: entry, name: entry } : { id: String(entry?.id ?? ''), name: String(entry?.name ?? entry?.id ?? '') }))
		.filter((entry) => entry.id !== '');
}

/**
 * A `ctx.llm`-shaped facade backed by one HTTP endpoint.
 *
 * @param {{baseURL:string, apiKey:string, name?:string}} provider
 * @param {{fetchImpl?:Function}} [options]
 */
export function createCustomLlm(provider, options = {}) {
	const fetchImpl = options.fetchImpl ?? fetch;
	const base = provider?.baseURL ?? '';
	const apiKey = provider?.apiKey ?? '';
	return {
		async *stream(request) {
			const url = chatURL(base);
			if (url === '') {
				yield { type: 'finish', kind: 'error', failure: { code: 'NO_BASE_URL' } };
				return;
			}
			let response;
			try {
				response = await fetchImpl(url, {
					method: 'POST',
					headers: headers(apiKey),
					body: JSON.stringify({
						model: request?.model,
						messages: toApiMessages(request?.messages),
						stream: false
					})
				});
			} catch (error) {
				yield { type: 'finish', kind: 'error', failure: { code: 'NETWORK', message: String((error && error.message) || error) } };
				return;
			}
			if (response.ok === false) {
				let detail = '';
				try {
					detail = String((await response.text()).slice(0, 300));
				} catch {
					detail = '';
				}
				yield { type: 'finish', kind: 'error', failure: { code: 'HTTP_' + response.status, message: detail } };
				return;
			}
			let body;
			try {
				body = await response.json();
			} catch (error) {
				yield { type: 'finish', kind: 'error', failure: { code: 'BAD_JSON', message: String((error && error.message) || error) } };
				return;
			}
			const text = String(body?.choices?.[0]?.message?.content ?? '');
			// Emit in slices so progress reporting still moves on long answers.
			for (let index = 0; index < text.length; index += 4000) {
				yield { type: 'text-delta', text: text.slice(index, index + 4000) };
			}
			yield { type: 'finish', kind: 'ok' };
		}
	};
}
