/**
 * Browser half of the summary panel.
 *
 * Two surfaces share one state machine:
 *   - the workbench business panel (always available in workbench mode);
 *   - an optional composer-toolbar button, which opens the right sidebar tab.
 *
 * The panel never invents content: it fetches the numbered question list from
 * `/api/summary-bridge/questions`, lets the user pick, and then synthesises the
 * `/conclude` instruction the existing skill already understands.
 */
window.__ModuleLoader__.load({
	id: 'summary-bridge-panel',
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

		const React = require('react');
		const h = React.createElement;

		const API = '/api/summary-bridge/questions';
		const API_PROGRESS = '/api/summary-bridge/progress';
		const STORE_KEY = 'summary-bridge-panel.v1';
		const API_RUN = '/api/summary-bridge/run';
		const API_TASKS = '/api/summary-bridge/tasks';
		const API_MODELS = '/api/summary-bridge/models';
		// Was referenced by the settings effect but never declared: every load and
		// save threw a ReferenceError, so host-side settings silently never worked.
		const API_SETTINGS = '/api/summary-bridge/settings';
		const API_UNDO = '/api/summary-bridge/undo';
		const API_PROVIDERS = '/api/summary-bridge/providers';
		const API_PROVIDER_MODELS = '/api/summary-bridge/provider-models';
		const API_RECORDS = '/api/summary-bridge/records';
		const API_SESSIONS = '/api/summary-bridge/sessions';
		const API_MARKS = '/api/summary-bridge/marks';

		const state = {
			inputs: new Map(),
			lastSessionId: undefined,
			sidebarRight: undefined,
			uiWorkspace: undefined,
			/** Resolved lazily: a missing service must not block mounting. */
			service: () => undefined
		};

		/** Quote a path only when it needs quoting. */
		function quotePath(path) {
			return /\s/u.test(path) ? '"' + path + '"' : path;
		}

		/** Compose the command the existing `conclude` skill understands. */
		function composeCommand(tasks) {
			const single = tasks.length === 1 ? tasks[0] : undefined;
			if (single !== undefined && single.mode === 'merge') {
				return `/conclude ${single.ids.join(' ')} ${quotePath(single.dir)}`;
			}
			if (single !== undefined) {
				return `/conclude ${single.ids.join(',')} ${quotePath(single.dir)}`;
			}
			const payload = {
				tasks: tasks.map((task) => ({ ids: task.ids, mode: task.mode, dir: task.dir }))
			};
			return '/conclude ' + JSON.stringify(payload);
		}

		/**
		 * Ask the host for a folder.
		 *
		 * The desktop shell exposes a preload bridge; a plain web build routes
		 * through the workspace service. Same two branches the native picker uses.
		 */
		async function pickFolder() {
			const desktop = globalThis.__DSH_DIRECTORY_PICKER__;
			if (desktop !== undefined && typeof desktop.pick === 'function') {
				const picked = await desktop.pick();
				return typeof picked === 'string' ? picked : null;
			}
			const workspace = state.uiWorkspace;
			if (workspace !== undefined && typeof workspace.pickDirectory === 'function') {
				const picked = await workspace.pickDirectory();
				return typeof picked === 'string' ? picked : null;
			}
			throw new Error('没有可用的目录选择器');
		}

		function submit(command) {
			const actions = state.lastSessionId === undefined ? undefined : state.inputs.get(state.lastSessionId);
			if (actions === undefined) return '找不到当前会话的输入口，请在该会话里点一次这个面板';
			try {
				actions.setDraft(command);
				actions.submit();
				return '';
			} catch (error) {
				return String((error && error.message) || error);
			}
		}

		/** Normalize text so markdown punctuation does not defeat the match. */
		function flat(text) {
			return String(text).replace(/[\s>*_`#|~\[\]()]/gu, '');
		}

		/** Every document the chat might live in: ours, and the parent frame's. */
		function searchDocuments() {
			const roots = [document];
			try {
				if (window.top !== undefined && window.top !== window && window.top.document !== undefined) roots.push(window.top.document);
			} catch {
				// Cross-origin parent: not reachable from here.
			}
			return roots;
		}

		/** The window a document belongs to. */
		function ownerWindow(root) {
			return root === document ? window : (root.defaultView ?? null);
		}

		/**
		 * Scroll the conversation to the message that contains this question.
		 *
		 * Only messages already rendered can be found: the transcript is paged, so
		 * an early turn is simply absent until the reader scrolls up to it.
		 *
		 * @returns {{ok:boolean, detail:string}}
		 */
		function locateInConversation(text) {
			const raw = String(text).replace(/\s+/gu, ' ').trim();
			const needle = flat(text).slice(0, 18);
			if (needle.length < 4) return { ok: false, detail: '问题太短，无法定位' };

			const roots = searchDocuments();
			let scanned = 0;
			let best = null;
			for (const root of roots) {
				let nodes;
				try {
					nodes = root.querySelectorAll('div, p, span, li, pre');
				} catch {
					continue;
				}
				for (const element of nodes) {
					scanned += 1;
					if (element.closest !== undefined && element.closest('[data-summary-panel]') !== null) continue;
					const content = element.textContent ?? '';
					if (content.length === 0) continue;
					if (!flat(content).includes(needle)) continue;
					if (best === null || content.length < (best.textContent ?? '').length) best = element;
				}
			}

			if (best !== null) {
				flash(best);
				return { ok: true, detail: '' };
			}

			// Second chance: the browser's own text search scrolls and even reaches frames.
			for (const root of roots) {
				const win = ownerWindow(root);
				if (win === null || typeof win.find !== 'function') continue;
				try {
					if (win.find(raw.slice(0, 20), false, false, true, false, true, false) === true) return { ok: true, detail: '' };
				} catch {
					// Ignore: window.find is non-standard.
				}
			}

			return { ok: false, detail: '这条消息不在当前已加载的视图里（早期轮次需先向上滚动加载）；扫了 ' + roots.length + ' 个文档、' + scanned + ' 个节点' };
		}
		/** How long the ring stays solid, then how long it takes to fade away. */
		const FLASH_HOLD_MS = 3000;
		const FLASH_FADE_MS = 1000;
		const FLASH_COLOUR = 'rgba(255,196,0,.95)';
		/**
		 * The one ring currently on screen.
		 *
		 * Kept in module state, not read back off `element.style`: reading the style
		 * back is how a second 定位 used to capture the *highlight* as the
		 * "previous" value and leave a ring behind for good.
		 */
		let flashState = null;

		/** Drop the current ring and put the element's own styling back. */
		function clearFlash() {
			if (flashState === null) return;
			const { element, original, timers } = flashState;
			flashState = null;
			for (const timer of timers) clearTimeout(timer);
			try {
				element.style.outline = original.outline;
				element.style.outlineOffset = original.outlineOffset;
				element.style.transition = original.transition;
			} catch {
				// The row may already be unmounted.
			}
		}

		/**
		 * Ring the target row: solid for 3 s, then a 1 s fade, then gone.
		 *
		 * Idempotent — a new locate clears the previous ring first, so two clicks
		 * can never stack timers or leave a permanent frame.
		 */
		function flash(element) {
			clearFlash();
			element.scrollIntoView({ block: 'center', behavior: 'smooth' });
			const original = {
				outline: element.style.outline,
				outlineOffset: element.style.outlineOffset,
				transition: element.style.transition
			};
			// Ring first, transition second: the ring must appear instantly, only the
			// later colour change is meant to animate.
			element.style.outline = '2px solid ' + FLASH_COLOUR;
			element.style.outlineOffset = '2px';
			element.style.transition = 'outline-color ' + FLASH_FADE_MS + 'ms ease-out';
			const still = () => flashState !== null && flashState.element === element;
			const fade = setTimeout(() => {
				// Only the colour animates; the ring stays laid out while it fades.
				if (still()) element.style.outlineColor = 'rgba(255,196,0,0)';
			}, FLASH_HOLD_MS);
			const restore = setTimeout(() => {
				if (still()) clearFlash();
			}, FLASH_HOLD_MS + FLASH_FADE_MS + 80);
			flashState = { element, original, timers: [fade, restore] };
		}

		/**
		 * Jump to one turn by its event seq.
		 *
		 * The same route `dsh-synapse` uses for “在 DSH 打开”:
		 *   1. the Chat view's node set carries `anchorSeq` next to the user's
		 *      message seq, so seq -> node key is exact;
		 *   2. the renderer stamps `data-chat-node-key` / `data-chat-anchor-key`
		 *      on the row, so node key -> DOM row is one query;
		 *   3. when that turn sits outside the loaded window,
		 *      `session.loadThrough(seq)` pages history back until it is covered.
		 *
		 * Falls back to the text scan when the services are missing.
		 *
		 * @returns {Promise<{ok:boolean, detail:string}>}
		 */
		async function jumpToTurn(seq) {
			const sessionId = state.lastSessionId;
			const sessions = state.service('sessions');
			const conversation = state.service('uiConversation');
			if (typeof seq !== 'number') return { ok: false, detail: '这条提问没有序号信息' };
			if (sessions === undefined || conversation === undefined) return { ok: false, detail: '宿主未提供会话视图接口' };
			if (sessionId === undefined) return { ok: false, detail: '当前会话未就绪' };

			let chat;
			let session;
			try {
				session = sessions.binding(sessionId)?.session;
				chat = conversation.binding(sessionId).target('chat');
			} catch {
				return { ok: false, detail: '读取会话视图失败' };
			}
			if (chat === undefined) return { ok: false, detail: '没有聊天视图' };

			// Reading the view requires a subscriber; `target('chat')` only starts
			// tracking once something listens.
			const unsubscribe = typeof chat.subscribe === 'function' ? chat.subscribe(() => {}) : () => {};
			const pickKey = () => {
				let snapshot;
				try {
					snapshot = chat.getSnapshot();
				} catch {
					return undefined;
				}
				const nodes = snapshot?.nodes;
				if (nodes === undefined || nodes === null) return undefined;
				const list = typeof nodes.values === 'function' ? [...nodes.values()] : Array.isArray(nodes) ? nodes : Object.values(nodes);
				let exact;
				let before;
				for (const node of list) {
					const anchor = node?.anchorSeq;
					if (typeof anchor !== 'number') continue;
					if (anchor === seq) exact = node;
					else if (anchor < seq && (before === undefined || anchor > before.anchorSeq)) before = node;
				}
				return (exact ?? before)?.key;
			};
			const findRow = (key) => {
				const escaped =
					typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : String(key).replace(/["\\]/gu, '\\$&');
				for (const root of searchDocuments()) {
					let row = null;
					try {
						row = root.querySelector('[data-chat-node-key="' + escaped + '"]');
						if (row === null) row = root.querySelector('[data-chat-anchor-key="' + escaped + '"]');
					} catch {
						row = null;
					}
					if (row !== null && row !== undefined) return row;
				}
				return null;
			};
			try {
				if (pickKey() === undefined && typeof session?.loadThrough === 'function') {
					// Pulls Turn-aligned pages backwards until the window covers seq.
					try {
						await session.loadThrough(seq);
					} catch {
						// A refused page load still leaves the polling below a chance.
					}
				}
				for (let attempt = 0; attempt < 14; attempt += 1) {
					const key = pickKey();
					if (key !== undefined) {
						const row = findRow(key);
						if (row !== null) {
							flash(row);
							return { ok: true, detail: '' };
						}
					}
					await new Promise((resolve) => setTimeout(resolve, 110));
				}
				return { ok: false, detail: '历史没有加载到这条提问（seq ' + seq + '）' };
			} finally {
				try {
					unsubscribe();
				} catch {
					// Ignore: the view may already be gone.
				}
			}
		}

		/** `2026-11-28 13:26` today → `13:26`; other days keep the date. */
		function formatTime(value) {
			if (typeof value !== 'number' || Number.isFinite(value) === false) return '';
			const date = new Date(value);
			const now = new Date();
			const pad = (number) => (number < 10 ? '0' + number : String(number));
			const clock = pad(date.getHours()) + ':' + pad(date.getMinutes());
			const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
			return sameDay ? clock : pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + clock;
		}

		/** Byte counts as the file manager shows them. */
		function formatSize(bytes) {
			if (typeof bytes !== 'number' || Number.isFinite(bytes) === false) return '';
			if (bytes < 1024) return bytes + ' B';
			if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
			return (bytes / 1024 / 1024).toFixed(1) + ' MB';
		}

		/** Last segment of a Windows or POSIX path. */
		function baseName(path) {
			const parts = String(path).split(/[\\/]/u);
			return parts[parts.length - 1] || String(path);
		}

		/** Type badge for the file card: letter(s) + colour family. */
		const FILE_BADGES = [
			[/(\.docx?|\.rtf)$/iu, 'W', '#4c8dff'],
			[/(\.xlsx?|\.csv)$/iu, 'X', '#3fb950'],
			[/(\.pptx?)$/iu, 'P', '#e3743a'],
			[/(\.pdf)$/iu, 'P', '#e5534b'],
			[/(\.(md|markdown|txt|log|mdx))$/iu, 'M', '#9aa0a6'],
			[/(\.(png|jpe?g|gif|webp|svg|bmp))$/iu, 'I', '#a371f7'],
			[/(\.(py|js|mjs|cjs|ts|tsx|json|ya?ml|ps1|sh|bat|html|css|mjs))$/iu, '<>', '#c7922f']
		];

		function fileBadge(path) {
			const value = String(path);
			for (const [pattern, label, colour] of FILE_BADGES) {
				if (pattern.test(value)) return { label, colour, tint: colour + '2e' };
			}
			const extension = /\.([A-Za-z0-9]+)$/u.exec(value);
			return {
				label: extension === null ? '?' : extension[1].slice(0, 2).toUpperCase(),
				colour: '#8b949e',
				tint: 'rgba(139,148,158,.22)'
			};
		}

		/** Copy one path and say what happened. */
		function copyPath(path) {
			try {
				navigator.clipboard.writeText(path);
				return '已复制路径';
			} catch {
				return '复制失败，请手动选中路径';
			}
		}

		/**
		 * Open a produced file through DSH, else hand the path to the clipboard.
		 *
		 * @returns {Promise<string>} empty on success, else a message to show.
		 */
		async function revealPath(path) {
			const open = state.service('remote')?.session?.openWorkspacePath;
			if (typeof open === 'function') {
				try {
					const result = await open({ path });
					if (result !== undefined && result !== null && result.ok === false) {
						throw new Error(String(result.error?.message ?? result.error ?? '未知错误'));
					}
					return '';
				} catch (error) {
					return '打开失败：' + String((error && error.message) || error);
				}
			}
			try {
				await navigator.clipboard.writeText(path);
				return '没有可用的打开接口，已复制路径';
			} catch {
				return '没有可用的打开接口';
			}
		}

		/**
		 * Appearance follows the operating system, not the host page.
		 *
		 * Native `<option>` popups on Windows take their background from the page
		 * colour-scheme, so a dark-only palette left option text invisible in a
		 * light system (white on white).
		 */
		function useSystemTheme(mode) {
			const read = () => {
				try {
					return typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches === true : true;
				} catch {
					return true;
				}
			};
			const [systemDark, setDark] = React.useState(read);
			React.useEffect(() => {
				if (typeof matchMedia !== 'function') return undefined;
				let media;
				try {
					media = matchMedia('(prefers-color-scheme: dark)');
				} catch {
					return undefined;
				}
				const onChange = (event) => setDark(event?.matches === true);
				if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
				else if (typeof media.addListener === 'function') media.addListener(onChange);
				return () => {
					if (typeof media.removeEventListener === 'function') media.removeEventListener('change', onChange);
					else if (typeof media.removeListener === 'function') media.removeListener(onChange);
				};
			}, []);
			if (mode === 'dark') return true;
			if (mode === 'light') return false;
			return systemDark;
		}

		/** Colours that have to be set explicitly (native controls, cards). */
		function paletteFor(dark) {
			return dark
				? { page: 'transparent', text: '#e6e6e6', field: '#1f1f1f', option: '#262626', optionText: '#e8e8e8', card: 'rgba(127,127,127,.06)', cardHover: 'rgba(127,127,127,.13)' }
				: { page: '#ffffff', text: '#1c1c1c', field: '#ffffff', option: '#ffffff', optionText: '#1a1a1a', card: 'rgba(0,0,0,.03)', cardHover: 'rgba(0,0,0,.07)' };
		}

		/** Invisible composer occupant: stashes `inputActions` per Session. */
		function InputBridge(props) {
			React.useEffect(() => {
				if (props.sessionId === undefined || props.inputActions === undefined) return undefined;
				state.inputs.set(props.sessionId, props.inputActions);
				if (state.lastSessionId !== props.sessionId) {
					state.lastSessionId = props.sessionId;
					try {
						window.dispatchEvent(new CustomEvent('summary-bridge:session', { detail: props.sessionId }));
					} catch {
						// Fall back to "newest" when the frame lacks CustomEvent.
					}
				}
				return undefined;
			}, [props.sessionId, props.inputActions]);
			return null;
		}

		const styles = {
			// height:100% made the panel stretch to the whole sidebar and pushed the
			// controls below the fold; a capped list keeps the panel a compact card.
			root: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10, fontSize: 12.5, height: '100%', maxHeight: '100%', boxSizing: 'border-box', overflowY: 'auto' },
			row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
			list: { flex: '0 0 46vh', height: '46vh', minHeight: 260, overflowY: 'auto', border: '1px solid rgba(127,127,127,.25)', borderRadius: 8, padding: 4 },
			item: { display: 'flex', gap: 6, padding: '3px 6px', borderRadius: 6, alignItems: 'flex-start' },
			no: { fontFamily: 'ui-monospace, monospace', opacity: 0.65, flex: '0 0 auto', minWidth: 26 },
			question: { flex: '1 1 auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
			input: { flex: '1 1 220px', padding: '5px 8px', borderRadius: 6, border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', font: 'inherit' },
			button: { padding: '4px 10px', borderRadius: 6, cursor: 'pointer', border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', font: 'inherit' },
			primary: { padding: '5px 14px', borderRadius: 6, cursor: 'pointer', border: '1px solid rgba(127,127,127,.5)', background: 'rgba(127,127,127,.12)', color: 'inherit', font: 'inherit' },
			hint: { opacity: 0.65, fontSize: 12 },
			detail: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12, lineHeight: 1.5, borderLeft: '2px solid rgba(127,127,127,.35)', paddingLeft: 8, marginLeft: 10 },
			// The expanded row: one quiet column, a two-column meta grid, then the
			// files this turn produced. Left rule keeps it visually attached to Q.
			detailBox: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, lineHeight: 1.55, borderLeft: '2px solid rgba(127,127,127,.35)', padding: '2px 0 8px 10px', marginLeft: 14 },
			detailQuestion: { fontWeight: 600, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
			metaGrid: { display: 'grid', gridTemplateColumns: '2.6em 1fr', gap: '2px 8px', alignItems: 'baseline' },
			metaLabel: { opacity: 0.5, fontSize: 11 },
			metaValue: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', opacity: 0.85 },
			sectionLabel: { fontSize: 11, opacity: 0.5, marginTop: 2 },
			// One card per produced file, shaped like DSH's own attachment cards:
			// type badge, name over path, meta + chevron on the right.
			fileCard: { display: 'flex', alignItems: 'center', gap: 10, padding: '9px 10px', border: '1px solid rgba(127,127,127,.22)', borderRadius: 10, background: 'rgba(127,127,127,.06)', cursor: 'pointer', minWidth: 0 },
			fileBadge: { flex: '0 0 auto', width: 30, height: 30, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, letterSpacing: '.02em' },
			fileText: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 },
			fileName: { fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
			filePath: { fontSize: 11, opacity: 0.5, fontFamily: 'ui-monospace, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' },
			fileSide: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 6 },
			fileMeta: { fontSize: 11, opacity: 0.5, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
			fileChevron: { opacity: 0.35, fontSize: 16, lineHeight: 1 },
			emptyFiles: { fontSize: 12, opacity: 0.5, padding: '2px 0 2px 2px' },
			// One line per top-level heading of the answer: a quiet outline, no prose.
			headingRow: { display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 },
			headingMark: { flex: '0 0 auto', opacity: 0.35, fontSize: 10 },
			headingText: { minWidth: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.8 },
			// Add-model form: label column + control, one row per field.
			formRow: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
			formLabel: { flex: '0 0 5.2em', fontSize: 12, opacity: 0.6 },
			link: { padding: '0 4px', border: 'none', background: 'transparent', color: 'inherit', opacity: 0.7, cursor: 'pointer', fontSize: 12, textDecoration: 'underline', whiteSpace: 'nowrap', flex: '0 0 auto' },
			card: { border: '1px solid rgba(127,127,127,.25)', borderRadius: 8, padding: 8, display: 'flex', flexDirection: 'column', gap: 4 },
			bar: { height: 4, borderRadius: 2, background: 'rgba(127,127,127,.2)', overflow: 'hidden' },
			barFill: (percent) => ({ height: '100%', width: percent + '%', background: 'currentColor', opacity: 0.55, transition: 'width .3s' })
		};

		function SummaryPanel() {
			const [themeMode, setThemeMode] = React.useState('system');
			const [answerLimit, setAnswerLimit] = React.useState(4000);
			const [promptPreset, setPromptPreset] = React.useState('default');
			const [customPrompt, setCustomPrompt] = React.useState('');
			const [customPresets, setCustomPresets] = React.useState([]);
			const [instructions, setInstructions] = React.useState('');
			const [vision, setVision] = React.useState(false);
			const [records, setRecords] = React.useState([]);
			const [showArchivedRecords, setShowArchivedRecords] = React.useState(false);
			const [sessionRows, setSessionRows] = React.useState([]);
			const [sessionFilter, setSessionFilter] = React.useState('hide');
			const [draftName, setDraftName] = React.useState('');
			const [draftScenario, setDraftScenario] = React.useState('');
			const [draftBody, setDraftBody] = React.useState('');
			const [formats, setFormats] = React.useState({ docx: false, pdf: false });
			const dark = useSystemTheme(themeMode);
			const palette = paletteFor(dark);
			const [questions, setQuestions] = React.useState([]);
			const [loading, setLoading] = React.useState(true);
			const [error, setError] = React.useState('');
			const [selected, setSelected] = React.useState(() => new Set());
			const [mode, setMode] = React.useState('merge');
			const [dir, setDir] = React.useState('');
			const [tasks, setTasks] = React.useState([]);
			const [saved, setSaved] = React.useState([]);
			const [tick, setTick] = React.useState(0);
			const [detail, setDetail] = React.useState(null);
			const [bg, setBg] = React.useState([]);
			const [models, setModels] = React.useState(null);
			const [modelPick, setModelPick] = React.useState('session');
			const [providers, setProviders] = React.useState([]);
			const [adding, setAdding] = React.useState(false);
			const [draft, setDraft] = React.useState({ name: '', baseURL: '', apiKey: '', model: '' });
			const [draftModels, setDraftModels] = React.useState([]);
			// Bumped after adding/removing a provider so the catalog is refetched.
			const [modelEpoch, setModelEpoch] = React.useState(0);
			const [sessions, setSessions] = React.useState([]);
			const restored = React.useRef(false);
			const [sessionFile, setSessionFile] = React.useState('');
			const [sessionId, setSessionId] = React.useState('');
			const [showSettings, setShowSettings] = React.useState(false);
			const [showSessions, setShowSessions] = React.useState(false);
			const [questionFilter, setQuestionFilter] = React.useState('all');
			const [source, setSource] = React.useState('');
			const [message, setMessage] = React.useState('');
			const mounted = React.useRef(true);
			// Declared before `refresh` so the button can call the puller defined later.
			const pullHostRef = React.useRef(null);

			React.useEffect(() => {
				mounted.current = true;
				return () => {
					mounted.current = false;
				};
			}, []);

			const refresh = React.useCallback(async () => {
				setLoading(true);
				if (typeof pullHostRef.current === 'function') void pullHostRef.current();
				setError('');
				try {
					const query = sessionFile !== '' ? '?input=' + encodeURIComponent(sessionFile) : sessionId === '' ? '' : '?session=' + encodeURIComponent(sessionId);
					const target = API + query;
					const response = await fetch(target, { headers: { accept: 'application/json' } });
					const body = await response.json();
					if (mounted.current === false) return;
					if (body.error !== undefined) {
						setError('读不到会话日志：' + body.error + (body.path === undefined ? '' : ' ' + body.path));
						setQuestions([]);
					} else {
						setQuestions(body.questions ?? []);
						setSource(body.source ?? '');
					}
				} catch (failure) {
					if (mounted.current) setError('请求失败：' + String((failure && failure.message) || failure));
				} finally {
					if (mounted.current) setLoading(false);
				}
			}, [sessionFile, sessionId]);

			/**
			 * Keep the list current without the user clicking 刷新.
			 *
			 * Only replaces state when the shape actually changed, so an open
			 * 详情 panel or a selection is not thrown away every few seconds.
			 */
			React.useEffect(() => {
				let cancelled = false;
				let lastKey = '';
				const poll = async () => {
					const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
					if (cancelled || hidden) return;
					try {
						const query = sessionFile !== '' ? '?input=' + encodeURIComponent(sessionFile) : sessionId === '' ? '' : '?session=' + encodeURIComponent(sessionId);
						const response = await fetch(API + query, { headers: { accept: 'application/json' } });
						const body = await response.json();
						if (cancelled || Array.isArray(body.questions) === false) return;
						const key = body.questions.length + '|' + (body.questions[body.questions.length - 1]?.seq ?? '') + '|' + body.questions.reduce((sum, item) => sum + item.answerChars, 0);
						if (key === lastKey) return;
						lastKey = key;
						setQuestions(body.questions);
						setSource(body.source ?? '');
						setError('');
					} catch {
						// Keep the current list; the next tick retries.
					}
				};
				const timer = setInterval(poll, 5000);
				poll();
				return () => {
					cancelled = true;
					clearInterval(timer);
				};
			}, [sessionFile, sessionId]);

			/** The Session this panel belongs to, announced by the composer bridge. */
			React.useEffect(() => {
				const onSession = (event) => {
					const next = event?.detail;
					if (typeof next === 'string') setSessionId(next);
				};
				window.addEventListener('summary-bridge:session', onSession);
				if (typeof state.lastSessionId === 'string') setSessionId(state.lastSessionId);
				return () => window.removeEventListener('summary-bridge:session', onSession);
			}, []);
			/** Ask the host which provider/model a run would use; never hang the panel. */
			React.useEffect(() => {
				let cancelled = false;
				(async () => {
					const controller = new AbortController();
					const timer = setTimeout(() => controller.abort(), 6000);
					try {
						const response = await fetch(API_MODELS, { headers: { accept: 'application/json' }, signal: controller.signal });
						const body = await response.json();
						if (cancelled) return;
						setModels(body);
						// "session" is the default and needs no rewrite; only a session we
						// failed to identify falls back to a concrete provider/model.
						setModelPick((previous) => {
							if (previous !== '' && previous !== 'session') return previous;
							if (body.session !== null && body.session !== undefined) return 'session';
							const fallback = body.chosen;
							if (fallback !== null && fallback !== undefined) return fallback.provider + '|' + fallback.model;
							return previous;
						});
					} catch (error) {
						if (!cancelled) setModels({ catalog: [], chosen: null, reason: String((error && error.name) || error) });
					} finally {
						clearTimeout(timer);
					}
				})();
				return () => {
					cancelled = true;
				};
			}, [modelEpoch]);
			/** Panel-added providers; reloaded after every save/delete. */
			React.useEffect(() => {
				let cancelled = false;
				(async () => {
					try {
						const response = await fetch(API_PROVIDERS, { headers: { accept: 'application/json' } });
						const body = await response.json();
						if (cancelled || Array.isArray(body.providers) === false) return;
						setProviders(body.providers);
					} catch {
						// Keep the list as it was.
					}
				})();
				return () => {
					cancelled = true;
				};
			}, [modelEpoch]);
			/** Persistent conclude history + session index (both host-side). */
			React.useEffect(() => {
				let cancelled = false;
				const load = async () => {
					try {
						const [recordResponse, sessionResponse] = await Promise.all([
							fetch(API_RECORDS + (showArchivedRecords ? '?archived=1' : ''), { headers: { accept: 'application/json' } }),
							fetch(API_SESSIONS + '?filter=' + sessionFilter, { headers: { accept: 'application/json' } })
						]);
						const recordBody = await recordResponse.json();
						const sessionBody = await sessionResponse.json();
						if (cancelled) return;
						if (Array.isArray(recordBody.records)) setRecords(recordBody.records);
						if (Array.isArray(sessionBody.sessions)) setSessionRows(sessionBody.sessions);
					} catch {
						// Keep whatever was loaded last time.
					}
				};
				load();
				const timer = setInterval(load, 8000);
				return () => {
					cancelled = true;
					clearInterval(timer);
				};
			}, [showArchivedRecords, sessionFilter, modelEpoch]);

			/** Preferences live on the host so they survive a port change. */
			React.useEffect(() => {
				let cancelled = false;
				(async () => {
					try {
						const response = await fetch(API_SETTINGS, { headers: { accept: 'application/json' } });
						const body = await response.json();
						if (cancelled) return;
						if (typeof body.dir === 'string' && body.dir !== '') setDir(body.dir);
						if (body.mode === 'merge' || body.mode === 'split') setMode(body.mode);
						if (typeof body.modelPick === 'string' && body.modelPick !== '') setModelPick(body.modelPick);
						if (body.theme === 'system' || body.theme === 'light' || body.theme === 'dark') setThemeMode(body.theme);
						if (Number.isFinite(Number(body.answerLimit))) setAnswerLimit(Number(body.answerLimit));
						if (['default', 'detail', 'brief', 'custom'].includes(body.promptPreset)) setPromptPreset(body.promptPreset);
						if (typeof body.customPrompt === 'string') setCustomPrompt(body.customPrompt);
					if (Array.isArray(body.customPresets)) setCustomPresets(body.customPresets);
					if (typeof body.instructions === 'string') setInstructions(body.instructions);
						if (body.formats !== null && typeof body.formats === 'object') {
							setFormats({ docx: body.formats.docx === true, pdf: body.formats.pdf === true });
						}
					} catch {
						// Nothing stored yet.
					} finally {
						restored.current = true;
					}
				})();
				return () => {
					cancelled = true;
				};
			}, []);
			/** Recent session logs, so the panel is not stuck on "newest". */
			React.useEffect(() => {
				let cancelled = false;
				(async () => {
					try {
						const response = await fetch(API + '?list=1', { headers: { accept: 'application/json' } });
						const body = await response.json();
						if (cancelled || Array.isArray(body.files) === false) return;
						setSessions(body.files);
					} catch {
						// The picker stays empty; "newest" still works.
					}
				})();
				return () => {
					cancelled = true;
				};
			}, []);
			React.useEffect(() => {
				refresh();
			}, [refresh]);

			// Task cards survive a page reload or a Harness restart.
			React.useEffect(() => {
				try {
					const raw = window.localStorage.getItem(STORE_KEY);
					if (raw === null) return;
					const stored = JSON.parse(raw);
					if (Array.isArray(stored.tasks)) setTasks(stored.tasks);
					if (typeof stored.dir === 'string') setDir(stored.dir);
					if (stored.mode === 'merge' || stored.mode === 'split') setMode(stored.mode);
				} catch {
					// A broken value must never block the panel.
				}
			}, []);

			React.useEffect(() => {
				try {
					window.localStorage.setItem(STORE_KEY, JSON.stringify({ tasks, dir, mode }));
				} catch {
					// Storage may be unavailable; the panel still works in memory.
				}
			}, [tasks, dir, mode]);
			/** Mirror the same preferences to the host, debounced. */
			React.useEffect(() => {
				if (restored.current === false) return undefined;
				const timer = setTimeout(() => {
					fetch(API_SETTINGS, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ dir, mode, modelPick, theme: themeMode, answerLimit, promptPreset, customPrompt, instructions, formats, customPresets, vision })
					}).catch(() => undefined);
				}, 600);
				return () => clearTimeout(timer);
			}, [dir, mode, modelPick, themeMode, answerLimit, promptPreset, customPrompt, instructions, formats, customPresets, vision]);

			/**
			 * Save or delete one panel-added provider.
			 *
			 * @returns {Promise<string>} '' on success, else a message to show.
			 */
			const sendProviders = async (payload) => {
				try {
					const response = await fetch(API_PROVIDERS, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(payload)
					});
					const body = await response.json();
					if (response.ok === false || Array.isArray(body.providers) === false) {
						return '保存失败：' + String(body.error ?? body.message ?? response.status);
					}
					setProviders(body.providers);
					setModelEpoch((value) => value + 1);
					return '';
				} catch (failure) {
					return '请求失败：' + String((failure && failure.message) || failure);
				}
			};

			/** Favourite / archive one question, then reload the list. */
			const markQuestion = async (action, seq, value) => {
				try {
					const response = await fetch(API_MARKS, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ action, seq, value, session: sessionId === '' ? undefined : sessionId, input: sessionFile === '' ? undefined : sessionFile })
					});
					if (response.ok === false) {
						const body = await response.json();
						setMessage('标记失败：' + String(body.error ?? response.status));
						return;
					}
					await refresh();
				} catch (failure) {
					setMessage('标记失败：' + String((failure && failure.message) || failure));
				}
			};

			/** Favourite / archive one session, then reload the list. */
			const flagSession = async (action, id, value) => {
				try {
					const response = await fetch(API_SESSIONS, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ action, id, value })
					});
					if (response.ok === false) {
						const body = await response.json();
						setMessage('会话操作失败：' + String(body.error ?? response.status));
						return;
					}
					const refreshed = await fetch(API_SESSIONS + '?filter=' + sessionFilter, { headers: { accept: 'application/json' } });
					const body = await refreshed.json();
					if (Array.isArray(body.sessions)) setSessionRows(body.sessions);
				} catch (failure) {
					setMessage('会话操作失败：' + String((failure && failure.message) || failure));
				}
			};

			const toggle = (no) => {
				setSelected((previous) => {
					const next = new Set(previous);
					if (next.has(no)) next.delete(no);
					else next.add(no);
					return next;
				});
			};

			const ids = React.useMemo(() => [...selected].sort((left, right) => left - right), [selected]);

			/** Filtered rows: 收藏 / 未整理 / 隐藏已归档. */
			const visibleQuestions = React.useMemo(() => {
				const list = Array.isArray(questions) ? questions : [];
				if (questionFilter === 'favorite') return list.filter((item) => item.favorite === true);
				if (questionFilter === 'todo') return list.filter((item) => item.concluded !== true);
				if (questionFilter === 'archive') return list.filter((item) => item.archived === true);
				if (questionFilter === 'hideArchive') return list.filter((item) => item.archived !== true);
				return list;
			}, [questions, questionFilter]);

			/** Save the draft as a named preset, or update the selected one. */
			/** Next free 「自定义方案N」 — the name field is optional. */
			const autoPresetName = () => {
				const used = new Set((customPresets ?? []).map((item) => item.name));
				let index = 1;
				while (used.has('自定义方案' + index)) index += 1;
				return '自定义方案' + index;
			};

			const savePreset = () => {
				const name = draftName.trim();
				const prompt = draftBody.trim();
				if (prompt === '') {
					setMessage('方案内容不能为空');
					return;
				}
				const resolvedName = name === '' ? autoPresetName() : name;
				if (promptPreset.startsWith('custom:')) {
					const id = promptPreset.slice(7);
					setCustomPresets((previous) =>
						previous.map((item) =>
							item.id === id
								? { ...item, name: name === '' ? item.name : name, scenario: draftScenario.trim(), prompt }
								: item
						)
					);
					setMessage('已更新方案：' + (name === '' ? '原有名称' : name));
					return;
				}
				const id = 'p' + Date.now().toString(36);
				setCustomPresets((previous) => [...previous, { id, name: resolvedName, scenario: draftScenario.trim(), prompt }]);
				setPromptPreset('custom:' + id);
				setMessage('已保存方案：' + resolvedName);
			};

			/** Remove the selected custom preset. */
			const deletePreset = () => {
				if (promptPreset.startsWith('custom:') === false) return;
				const id = promptPreset.slice(7);
				setCustomPresets((previous) => previous.filter((item) => item.id !== id));
				setPromptPreset('default');
				setMessage('已删除该方案');
			};

			/** Keep the draft fields in sync with the selected preset. */
			React.useEffect(() => {
				if (promptPreset.startsWith('custom:') === false) {
					if (promptPreset === 'custom') {
						setDraftName('');
						setDraftScenario('');
						setDraftBody('');
					}
					return;
				}
				const id = promptPreset.slice(7);
				const preset = customPresets.find((item) => item.id === id);
				setDraftName(preset?.name ?? '');
				setDraftScenario(preset?.scenario ?? '');
				setDraftBody(preset?.prompt ?? '');
			}, [promptPreset, customPresets]);
			/** One click: send the current selection to the host and show its progress. */
			const run = async () => {
				if (ids.length === 0) {
					setMessage('先勾选至少一条问题');
					return;
				}
				const target = dir.trim();
				if (target === '') {
					setMessage('先填输出目录');
					return;
				}
				const card = { id: Date.now(), ids: ids.slice(), mode, dir: target, status: '运行中', percent: 10, background: true };
				setTasks((previous) => [...previous, card]);
				setMessage('');
				try {
					const response = await fetch(API_RUN, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							ids: card.ids,
							mode: card.mode,
							modelMode: modelPick === '' ? 'session' : 'custom',
							systemPrompt: promptPreset.startsWith('custom:')
								? (customPresets.find((item) => 'custom:' + item.id === promptPreset)?.prompt ?? '')
								: '',
							dir: target,
							session: sessionId === '' ? undefined : sessionId,
							answerLimit,
							promptPreset,
							customPrompt,
							instructions,
							vision,
							formats: [formats.docx === true ? 'docx' : '', formats.pdf === true ? 'pdf' : ''].filter((value) => value !== ''),
							// "session" sends nothing: the host then reuses the model this
							// conversation's last turn actually ran on.
							...(modelPick === '' || modelPick === 'session'
								? {}
								: (() => {
										const [provider, model] = modelPick.split('|');
										return { provider, model };
									})())
						})
					});
					const body = await response.json();
					if (response.ok === false) {
						setTasks((previous) => previous.map((item) => (item.id === card.id ? { ...item, status: '失败', percent: 100, error: body.error } : item)));
						setMessage('启动失败：' + (body.error ?? response.status));
						return;
					}
					setTasks((previous) => previous.map((item) => (item.id === card.id ? { ...item, hostId: body.id } : item)));
					setSelected(new Set());
				} catch (failure) {
					setTasks((previous) => previous.map((item) => (item.id === card.id ? { ...item, status: '失败', percent: 100, error: String(failure) } : item)));
					setMessage('请求失败：' + String((failure && failure.message) || failure));
				}
			};
			/** Undo one record: delete the files it produced and drop the card. */
			const revoke = async (task) => {
				const paths = String(task.savedPath ?? '')
					.split(' / ')
					.map((item) => item.trim())
					.filter((item) => item !== '');
				if (paths.length === 0) {
					setTasks((previous) => previous.filter((item) => item.id !== task.id));
					setMessage('这条记录没有文件路径，已从列表移除');
					return;
				}
				const confirmed = window.confirm('撤销会删除已生成的 ' + paths.length + ' 个文件：\n\n' + paths.join('\n') + '\n\n继续？');
				if (confirmed !== true) return;
				try {
					const response = await fetch(API_UNDO, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ paths })
					});
					const body = await response.json();
					const failed = body.failed ?? [];
					setTasks((previous) => previous.filter((item) => item.id !== task.id));
					setMessage(failed.length === 0 ? '已撤销，删除了 ' + (body.deleted ?? []).length + ' 个文件' : '已撤销，但有 ' + failed.length + ' 个文件没删掉：' + failed.map((item) => item.reason).join('、'));
				} catch (failure) {
					setMessage('撤销失败：' + String((failure && failure.message) || failure));
				}
			};
			/** Mirror host progress onto the cards created by 执行. */
			React.useEffect(() => {
				if (bg.length === 0) return;
				setTasks((previous) =>
					previous.map((task) => {
						if (task.hostId === undefined) return task;
						const host = bg.find((item) => item.id === task.hostId);
						if (host === undefined) return task;
						const files = host.files ?? [];
						return {
							...task,
							status: host.status === 'done' ? '已完成' : host.status === 'failed' ? '失败' : '运行中',
							percent: host.progress ?? task.percent,
							savedPath: files.length === 0 ? task.savedPath : files.join(' / '),
							error: host.error ?? task.error,
							model: host.model ?? task.model,
							finishedAt: task.finishedAt ?? (host.status === 'done' ? new Date().toLocaleTimeString('zh-CN', { hour12: false }) : undefined)
						};
					})
				);
			}, [bg]);

			/** Mirror host-side background tasks into the panel. */
			/** Pull host task state once; used by 刷新 and by the polling loop. */
			const pullHost = React.useCallback(async () => {
				try {
					const response = await fetch(API_TASKS, { headers: { accept: 'application/json' } });
					const body = await response.json();
					if (Array.isArray(body.tasks)) setBg(body.tasks);
				} catch {
					// Keep the previous snapshot.
				}
			}, []);
			pullHostRef.current = pullHost;
			const bgRunning = bg.some((item) => item.status === 'running');
			React.useEffect(() => {
				// Keep polling while anything the host is running, and never stop on a
				// stale snapshot: the old guard froze the card at 运行中 after the
				// first non-running poll.
				if (bgRunning === false && tasks.some((task) => task.hostId !== undefined && task.status !== '已完成' && task.status !== '失败') === false && bg.length > 0) {
					return undefined;
				}
				let cancelled = false;
				const pull = async () => {
					if (cancelled) return;
					await pullHost();
				};
				pull();
				const timer = setInterval(pull, 1500);
				return () => {
					cancelled = true;
					clearInterval(timer);
				};
			}, [bgRunning, bg.length, tasks, pullHost]);
			/** Poll the host for `已存：…` lines and retire finished task cards. */
			const submittedCount = tasks.filter((task) => task.status === '已提交').length;
			React.useEffect(() => {
				if (submittedCount === 0) return undefined;
				let cancelled = false;
				const poll = async () => {
					try {
						const progressQuery = sessionFile !== '' ? '?input=' + encodeURIComponent(sessionFile) : sessionId === '' ? '' : '?session=' + encodeURIComponent(sessionId);
						const response = await fetch(API_PROGRESS + progressQuery, { headers: { accept: 'application/json' } });
						const body = await response.json();
						if (cancelled) return;
						const entries = Array.isArray(body.entries) ? body.entries : [];
						setSaved(entries);
						setTasks((previous) => {
							// A split task writes one file per question; consume entries in order.
							const base = previous.reduce((value, task) => (task.baseline === undefined ? value : task.baseline), 0);
							let consumed = 0;
							for (const task of previous) {
								if (task.status === '已完成') consumed += task.mode === 'split' ? task.ids.length : 1;
							}
							return previous.map((task) => {
								if (task.status !== '已提交') return task;
								const need = task.mode === 'split' ? task.ids.length : 1;
								const available = entries.length - base - consumed;
								if (available >= need) {
									const slice = entries.slice(base + consumed, base + consumed + need);
									consumed += need;
									const chars = slice.reduce((sum, entry) => sum + (entry.chars ?? 0), 0);
									return {
										...task,
										status: '已完成',
										percent: 100,
										savedPath: slice.map((entry) => entry.path).join(' / '),
										savedChars: chars === 0 ? undefined : chars,
										finishedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false })
									};
								}
								return task.percent === 70 ? task : { ...task, percent: 70 };
							});
						});
					} catch {
						// Keep polling: the host may be restarting.
					}
				};
				const timer = setInterval(poll, 2500);
				poll();
				return () => {
					cancelled = true;
					clearInterval(timer);
				};
			}, [submittedCount, tick]);

			return h(
				'div',
				{ style: { ...styles.root, background: palette.page, color: palette.text, colorScheme: dark ? 'dark' : 'light' }, 'data-summary-panel': '1' },
				h(
					'div',
					{ style: { ...styles.row, flexWrap: 'nowrap', minWidth: 0, position: 'sticky', top: 0, zIndex: 2, background: palette.page, paddingBottom: 2 } },
					h('strong', null, '总结'),
					h('span', { style: styles.hint }, loading ? '读取中…' : '共 ' + questions.length + ' 问 · 已选 ' + selected.size),
					h('span', { style: { flex: '1 1 auto' } }),
					h('button', { type: 'button', style: styles.button, onClick: () => { setShowSessions((value) => !value); setShowSettings(false); } }, showSessions ? '返回' : '会话'),
					h('button', { type: 'button', style: styles.button, onClick: () => { setShowSettings((value) => !value); setShowSessions(false); } }, showSettings ? '返回' : '设置'),
					h('button', { type: 'button', style: styles.button, onClick: refresh }, '刷新')
				),
				error === '' ? null : h('div', { style: { color: 'salmon', fontSize: 12 } }, error),
				message === '' ? null : h('div', { style: { fontSize: 12, color: 'rgba(255,196,0,.95)', padding: '2px 2px 0' } }, message),
				// 会话面板：收藏 / 归档 / 是否已整理。用顶栏按钮切换，避免被列表滚走。
				showSessions
					? h(
					'div',
					{ style: { border: '1px solid rgba(127,127,127,.2)', borderRadius: 8, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 6 } },
					h('span', { style: { fontSize: 12, fontWeight: 600, opacity: 0.85 } }, '会话（' + sessionRows.length + (sessionFilter === 'only' ? ' 已归档' : '') + '）'),
					h(
						'div',
						{ style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 } },
						h(
							'div',
							{ style: styles.row },
							h('span', { style: styles.hint }, '筛选'),
							h(
								'select',
								{
									style: { ...styles.input, flex: '0 0 auto', background: palette.field, color: palette.text },
									value: sessionFilter,
									onChange: (event) => setSessionFilter(event.target.value)
								},
								[['hide', '隐藏已归档'], ['all', '全部'], ['only', '仅已归档']].map(([value, label]) =>
									h('option', { key: value, value, style: { background: palette.option, color: palette.optionText } }, label)
								)
							)
						),
						sessionRows.length === 0
							? h('span', { style: styles.hint }, '没有可显示的会话')
							: sessionRows.map((row) =>
									h(
										'div',
										{ key: row.id, style: { ...styles.card, opacity: row.archived ? 0.55 : 1 } },
										h(
											'div',
											{ style: styles.row },
											h('button', { type: 'button', style: { ...styles.link, fontSize: 14 }, title: row.favorite ? '取消收藏' : '收藏', onClick: () => flagSession('favorite', row.id, row.favorite !== true) }, row.favorite ? '★' : '☆'),
											h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 } , title: row.title }, row.title),
											row.concluded ? h('span', { style: { ...styles.hint, color: 'rgba(120,200,120,.95)' } }, '已整理') : null
										),
										h(
											'div',
											{ style: { display: 'flex', gap: 8, alignItems: 'center' } },
											h('span', { style: styles.hint }, row.mtime === null ? '' : formatTime(Date.parse(row.mtime))),
											h('span', { style: { flex: '1 1 auto' } }),
											h('button', { type: 'button', style: styles.link, onClick: () => setSessionFile(row.path) }, '查看'),
											h('button', { type: 'button', style: styles.link, onClick: () => flagSession('archive', row.id, row.archived !== true) }, row.archived ? '恢复' : '归档')
										)
									)
								)
					)
					)
					: null,
				showSettings
					? h(
							'div',
							{ style: { ...styles.list, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 } },
							h('div', { style: { fontWeight: 600 } }, '设置'),
							h(
								'div',
								{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
								h('span', { style: styles.hint }, '主题'),
								h(
									'select',
									{
										style: {
											...styles.input,
											flex: '0 0 auto',
											alignSelf: 'stretch',
											width: 'auto',
											background: palette.field,
											color: palette.text,
											colorScheme: dark ? 'dark' : 'light'
										},
										value: themeMode,
										onChange: (event) => setThemeMode(event.target.value)
									},
									['system', 'light', 'dark'].map((value) =>
										h(
											'option',
											{ key: value, value, style: { background: palette.option, color: palette.optionText } },
											value === 'system' ? '跟随系统（浅/深自动）' : value === 'light' ? '浅色' : '深色'
										)
									)
								)
							),
							// What one answer may cost, before anything is sent.
							h(
								'div',
								{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
								h('span', { style: styles.hint }, '单问送入模型的字数上限'),
								h(
									'div',
									{ style: { display: 'flex', gap: 8, alignItems: 'center' } },
									h('input', {
										type: 'number',
										min: 0,
										step: 500,
										style: { ...styles.input, flex: '0 0 120px', background: palette.field, color: palette.text },
										value: String(answerLimit),
										onChange: (event) => {
											const next = Number(event.target.value);
											setAnswerLimit(Number.isFinite(next) && next >= 0 ? Math.floor(next) : 0);
										}
									}),
									h('span', { style: styles.hint }, answerLimit === 0 ? '0 = 不限制（长回答会整段送进去，费钱）' : '字；超出则保留头 70% 与尾 30%')
								)
							),
							// Writing style preset.
							h(
								'div',
								{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
								h('span', { style: styles.hint }, '提示词'),
								h(
									'select',
									{
										style: {
											...styles.input,
											flex: '0 0 auto',
											alignSelf: 'stretch',
											width: 'auto',
											background: palette.field,
											color: palette.text,
											colorScheme: dark ? 'dark' : 'light'
										},
										value: promptPreset,
										onChange: (event) => setPromptPreset(event.target.value)
									},
									[
										['default', '精简（默认：合并重复、保留结构）'],
										['detail', '保留细节（宁长不丢，参数/命令全留）'],
										['brief', '只要结论（1-3 句/问，控制在原文 20%）'],
										...customPresets.map((preset) => ['custom:' + preset.id, preset.name + (preset.scenario === '' ? '' : '（' + preset.scenario + '）')]),
										['custom', '＋ 新建自定义方案…']
									].map(([value, label]) =>
										h('option', { key: value, value, style: { background: palette.option, color: palette.optionText } }, label)
									)
								),
								promptPreset === 'custom' || promptPreset.startsWith('custom:')
									? h(
											'div',
											{ style: { display: 'flex', flexDirection: 'column', gap: 6 } },
											h(
												'div',
												{ style: { display: 'flex', gap: 6 } },
												h('input', {
													style: { ...styles.input, flex: '1 1 40%', background: palette.field, color: palette.text },
													placeholder: '方案名称（可留空，自动命名「自定义方案N」）',
													value: draftName,
													onChange: (event) => setDraftName(event.target.value)
												}),
												h('input', {
													style: { ...styles.input, flex: '1 1 60%', background: palette.field, color: palette.text },
													placeholder: '应用场景，例如：技术文档问答、会议纪要、读书笔记',
													value: draftScenario,
													onChange: (event) => setDraftScenario(event.target.value)
												})
											),
											h('textarea', {
												rows: 6,
												style: { ...styles.input, flex: '0 0 auto', fontFamily: 'ui-monospace, monospace', fontSize: 11, resize: 'vertical', background: palette.field, color: palette.text },
												placeholder: '整段替换 system prompt，例如：你是笔记整理器，只输出 ## 开头的章节…',
												value: draftBody,
												onChange: (event) => setDraftBody(event.target.value)
											}),
											h(
												'div',
												{ style: { display: 'flex', gap: 8, alignItems: 'center' } },
												h('button', { type: 'button', style: styles.primary, onClick: savePreset }, promptPreset.startsWith('custom:') ? '保存修改' : '保存为新方案'),
												promptPreset.startsWith('custom:')
													? h('button', { type: 'button', style: styles.button, onClick: deletePreset }, '删除方案')
													: null,
												h('span', { style: styles.hint }, '保存后会出现在上面的下拉列表里')
											)
										)
									: null
							),
							// Extra formats, exported next to the Markdown.
							h(
								'div',
								{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
								// 图片交给模型：需要视觉模型，且会读附件二进制。
							h(
								'div',
								{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
								h('span', { style: styles.hint }, '图片'),
								h(
									'label',
									{ style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } },
									h('input', { type: 'checkbox', checked: vision, onChange: () => setVision((value) => value !== true) }),
									'把图片内容发给模型（需视觉模型；不勾则只用图名/回答推断）'
								)
							),
							h('span', { style: styles.hint }, '导出格式（Markdown 总会写）'),
								h(
									'div',
									{ style: { display: 'flex', gap: 14, alignItems: 'center' } },
									h(
										'label',
										null,
										h('input', { type: 'checkbox', checked: formats.docx === true, onChange: () => setFormats({ ...formats, docx: formats.docx !== true }) }),
										' DOCX'
									),
									h(
										'label',
										null,
										h('input', { type: 'checkbox', checked: formats.pdf === true, onChange: () => setFormats({ ...formats, pdf: formats.pdf !== true }) }),
										' PDF（需 LibreOffice，缺了会提示）'
									)
								)
							),
							h(
								'div',
								{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
								h('span', { style: styles.hint }, '后台模型'),
								h(
									'select',
									{
										// `styles.input` carries `flex: 1 1 220px` for horizontal
										// rows; inside this column it became a 220px-tall box.
										style: { ...styles.input, flex: '0 0 auto', alignSelf: 'stretch', width: 'auto', background: palette.field, color: palette.text, colorScheme: dark ? 'dark' : 'light' },
										value: modelPick,
										onChange: (event) => setModelPick(event.target.value)
									},
									h(
										'option',
										{ value: '', style: { background: palette.option, color: palette.optionText } },
										models?.sessionModel
											? '跟随当前会话（' + models.sessionModel.provider + ' / ' + models.sessionModel.model + '）'
											: '跟随当前会话（未识别，将用默认模型）'
									),
									(models?.catalog ?? []).flatMap((entry) =>
										(entry.models ?? []).map((name) => {
											const value = entry.provider + '|' + name;
											const label = (entry.name ?? entry.provider) + ' / ' + name + (entry.custom === true ? '（自定义）' : '');
											return h('option', { key: value, value, style: { background: palette.option, color: palette.optionText } }, label);
										})
									)
								),
								h('span', { style: styles.hint }, '选「跟随当前会话」时，用这个会话最近一次请求所用的模型；也可以指定其它提供方的模型。')
							),
							models === null
								? h('span', { style: styles.hint }, '读取模型目录…')
								: (models.catalog ?? []).length === 0
									? h('span', { style: { ...styles.hint, color: 'salmon' } }, '没有可用的提供方；执行时会退回原文导出')
									: h(
											'div',
											{ style: styles.hint },
											'可用提供方：' +
												(models.catalog ?? [])
													.map((entry) => (entry.name ?? String(entry.provider)) + '(' + (entry.models ?? []).length + ')')
													.join('、')
										),
							// Panel-owned endpoints: added here, usable immediately.
							h(
								'div',
								{ style: { borderTop: '1px solid rgba(127,127,127,.2)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 } },
								h(
									'div',
									{ style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
									h('span', { style: { fontWeight: 600 } }, '自定义模型'),
									h('span', { style: styles.hint }, '添加后出现在上面的下拉里'),
									h('span', { style: { flex: '1 1 auto' } }),
									h(
										'button',
										{ type: 'button', style: styles.button, onClick: () => setAdding((value) => !value) },
										adding ? '取消' : '＋ 添加模型'
									)
								),
								providers.length === 0
									? h('span', { style: styles.hint }, '还没有添加任何模型')
									: providers.map((provider) =>
											h(
												'div',
												{ key: provider.id, style: { ...styles.fileCard, background: palette.card } },
												h(
													'div',
													{ style: styles.fileText },
													h('div', { style: styles.fileName, title: provider.name }, provider.name),
													h(
														'div',
														{ style: styles.filePath, title: provider.baseURL },
														provider.baseURL +
															' · ' +
															(provider.models ?? []).join('、') +
															(provider.hasKey ? ' · 密钥 ' + provider.keyTail : ' · 无密钥')
													)
												),
												h(
													'button',
													{
														type: 'button',
														style: styles.link,
														onClick: async () => {
															const next = await sendProviders({ action: 'delete', id: provider.id });
															if (typeof next === 'string') setMessage(next);
														}
													},
													'删除'
												)
											)
										),
								adding
									? h(
											'div',
											{ style: { display: 'flex', flexDirection: 'column', gap: 6, border: '1px solid rgba(127,127,127,.25)', borderRadius: 8, padding: 10 } },
											h('span', { style: { fontWeight: 600 } }, '添加模型'),
											h(
												'label',
												{ style: styles.formRow },
												h('span', { style: styles.formLabel }, '显示名称'),
												h('input', {
													style: { ...styles.input, flex: '1 1 auto' },
													placeholder: '例如 OpenAI / 我的中转',
													value: draft.name,
													onChange: (event) => setDraft({ ...draft, name: event.target.value })
												})
											),
											h(
												'label',
												{ style: styles.formRow },
												h('span', { style: styles.formLabel }, 'API 地址'),
												h('input', {
													style: { ...styles.input, flex: '1 1 auto' },
													placeholder: 'https://api.openai.com/v1',
													value: draft.baseURL,
													onChange: (event) => setDraft({ ...draft, baseURL: event.target.value })
												})
											),
											h(
												'label',
												{ style: styles.formRow },
												h('span', { style: styles.formLabel }, 'API 密钥'),
												h('input', {
													style: { ...styles.input, flex: '1 1 auto' },
													type: 'password',
													placeholder: 'sk-…（本地保存）',
													value: draft.apiKey,
													onChange: (event) => setDraft({ ...draft, apiKey: event.target.value })
												})
											),
											h(
												'label',
												{ style: styles.formRow },
												h('span', { style: styles.formLabel }, '模型'),
												h('input', {
													style: { ...styles.input, flex: '1 1 auto' },
													placeholder: '例如 gpt-4o-mini',
													value: draft.model,
													onChange: (event) => setDraft({ ...draft, model: event.target.value })
												}),
												h(
													'button',
													{
														type: 'button',
														style: styles.button,
														title: '向这个地址请求 /models 列表',
														onClick: async () => {
															setMessage('正在拉取模型列表…');
															try {
																const response = await fetch(API_PROVIDER_MODELS, {
																	method: 'POST',
																	headers: { 'content-type': 'application/json' },
																	body: JSON.stringify({ baseURL: draft.baseURL, apiKey: draft.apiKey })
																});
																const body = await response.json();
																if (Array.isArray(body.models) === false) {
																	setMessage('拉取失败：' + (body.message ?? body.error ?? response.status));
																	return;
																}
																setDraftModels(body.models.map((entry) => entry.id));
																setMessage(body.models.length === 0 ? '这个地址没有返回任何模型' : '拉到 ' + body.models.length + ' 个模型，从下面的列表里选');
															} catch (failure) {
																setMessage('拉取失败：' + String((failure && failure.message) || failure));
															}
														}
													},
													'拉取'
												)
											),
											draftModels.length === 0
												? null
												: h(
														'select',
														{
															style: { ...styles.input, flex: '0 0 auto', alignSelf: 'stretch', background: palette.field, color: palette.text, colorScheme: dark ? 'dark' : 'light' },
															value: draft.model,
															onChange: (event) => setDraft({ ...draft, model: event.target.value })
														},
														h('option', { value: '', style: { background: palette.option, color: palette.optionText } }, '从拉取到的列表里选…'),
														draftModels.map((id) =>
															h('option', { key: id, value: id, style: { background: palette.option, color: palette.optionText } }, id)
														)
													),
											h(
												'div',
												{ style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
												h('button', { type: 'button', style: styles.button, onClick: () => setAdding(false) }, '取消'),
												h(
													'button',
													{
														type: 'button',
														style: styles.primary,
														onClick: async () => {
															const result = await sendProviders({
																action: 'save',
																provider: {
																	name: draft.name,
																	baseURL: draft.baseURL,
																	apiKey: draft.apiKey,
																	models: draft.model === '' ? [] : [draft.model]
																}
															});
															if (typeof result === 'string') {
																setMessage(result);
																return;
															}
															setAdding(false);
															setDraft({ name: '', baseURL: '', apiKey: '', model: '' });
															setDraftModels([]);
															setMessage('已添加，下拉里可以直接选它');
														}
													},
													'保存'
												)
											)
										)
									: null
							)
						)
					: h(
							'div',
							{ style: styles.list },
					h(
						'div',
						{ style: { display: 'flex', gap: 6, alignItems: 'center', padding: '0 2px 4px' } },
						h('span', { style: styles.hint }, '筛选'),
						h(
							'select',
							{
								style: { ...styles.input, flex: '0 0 auto', padding: '2px 4px', fontSize: 11, background: palette.field, color: palette.text },
								value: questionFilter,
								onChange: (event) => setQuestionFilter(event.target.value)
							},
							[['all', '全部'], ['favorite', '只看收藏'], ['todo', '只看未整理'], ['hideArchive', '隐藏已归档'], ['archive', '只看已归档']].map(([value, label]) =>
								h('option', { key: value, value, style: { background: palette.option, color: palette.optionText } }, label)
							)
						),
						h('span', { style: styles.hint }, visibleQuestions.length + ' / ' + questions.length)
					),
					visibleQuestions.length === 0
						? h('div', { style: { ...styles.hint, padding: 8 } }, loading ? '' : '没有符合筛选的问题')
						: visibleQuestions.map((item) =>
								h(
									'div',
									{ key: item.no, style: { ...styles.item, flexDirection: 'column', alignItems: 'stretch', gap: 2 } },
									h(
										'div',
										{ style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'nowrap', minWidth: 0 } },
										h('input', { type: 'checkbox', checked: selected.has(item.no), onChange: () => toggle(item.no), style: { flex: '0 0 auto' } }),
										h('span', { style: styles.no }, 'Q' + item.no),
										(item.images ?? 0) > 0 ? h('span', { style: { ...styles.hint, flex: '0 0 auto' }, title: (item.imageNames ?? []).join('、') }, '图' + item.images) : null,
										h(
											'span',
											{ style: { ...styles.question, flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
											item.question.replace(/\s+/gu, ' ')
										),
										item.concluded === true ? h('span', { style: { ...styles.hint, flex: '0 0 auto', color: 'rgba(120,200,120,.95)' }, title: '这问已经整理过' }, '已整理') : null,
										h(
											'button',
											{ type: 'button', style: styles.link, title: item.favorite === true ? '取消收藏' : '收藏这一问', onClick: () => markQuestion('favorite', item.seq, item.favorite !== true) },
											item.favorite === true ? '★' : '☆'
										),
										h(
											'button',
											{ type: 'button', style: styles.link, title: item.archived === true ? '取消归档' : '归档这一问', onClick: () => markQuestion('archive', item.seq, item.archived !== true) },
											item.archived === true ? '恢复' : '归档'
										),
										h(
											'button',
											{
												type: 'button',
												style: styles.link,
												title: '在会话中定位这条提问',
												onClick: async () => {
													const exact = await jumpToTurn(item.seq);
													if (exact.ok) {
														setMessage('');
														return;
													}
													// Services unavailable or history refused: fall back to the
													// text scan over whatever is already rendered.
													const fallback = locateInConversation(item.question);
													setMessage(fallback.ok ? '' : '定位失败：' + exact.detail + '；' + fallback.detail);
												}
											},
											'定位'
										),										h(
											'button',
											{
												type: 'button',
												style: styles.link,
												onClick: () => setDetail(detail === item.no ? null : item.no)
											},
											detail === item.no ? '收起' : '详情'
										)
									),
									detail === item.no
										? h(
												'div',
												{ style: styles.detailBox },
												h('div', { style: styles.detailQuestion }, item.question),
												h(
													'div',
													{ style: styles.metaGrid },
													h('span', { style: styles.metaLabel }, '提问'),
													h('span', { style: styles.metaValue }, formatTime(item.time) || '时间未知'),
													h('span', { style: styles.metaLabel }, '回答'),
													h(
														'span',
														{ style: styles.metaValue },
														item.answeredAt
															? formatTime(item.answeredAt) + ' · ' + item.answerChars + ' 字'
															: '未回答'
													),
													(item.images ?? 0) === 0 ? null : h('span', { style: styles.metaLabel }, '图片'),
													(item.images ?? 0) === 0
														? null
														: h(
																'span',
																{ style: styles.metaValue, title: (item.imageNames ?? []).join('、') },
																(item.imageNames ?? []).length === 0
																	? item.images + ' 张（无文件名）'
																	: (item.imageNames ?? []).join('、')
															)
												),
												h(
													'div',
													{ style: { display: 'flex', flexDirection: 'column', gap: 6 } },
													h(
														'div',
														{ style: styles.sectionLabel },
														'输出文件' + ((item.files ?? []).length === 0 ? '' : '（' + item.files.length + '）')
													),
													(item.files ?? []).length === 0
														? h('div', { style: styles.emptyFiles }, '没有输出文件')
														: (item.files ?? []).map((file) => {
																const badge = fileBadge(file.path);
																const missing = file.exists === false;
																return h(
																	'div',
																	{
																		key: file.path,
																		style: missing ? { ...styles.fileCard, background: palette.card, borderColor: 'rgba(250,128,114,.4)' } : { ...styles.fileCard, background: palette.card },
																		title: missing ? '文件已不在磁盘上：' + file.path : '打开：' + file.path,
																		onMouseEnter: (event) => {
																			if (event?.currentTarget) event.currentTarget.style.background = palette.cardHover;
																		},
																		onMouseLeave: (event) => {
																			if (event?.currentTarget) event.currentTarget.style.background = palette.card;
																		},
																		onClick: async () => setMessage(await revealPath(file.path))
																	},
																	h('span', { style: { ...styles.fileBadge, color: badge.colour, background: badge.tint } }, badge.label),
																	h(
																		'div',
																		{ style: styles.fileText },
																		h('div', { style: styles.fileName, title: baseName(file.path) }, baseName(file.path)),
																		h(
																			'div',
																			{
																				style: styles.filePath,
																				title: '复制：' + file.path,
																				onClick: (event) => {
																					// The card opens the file; the path line copies instead.
																					if (event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation();
																					setMessage(copyPath(file.path));
																				}
																			},
																			file.path
																		)
																	),
																	h(
																		'div',
																		{ style: styles.fileSide },
																		missing
																			? h('span', { style: { ...styles.fileMeta, color: 'salmon', opacity: 0.9 } }, '已不存在')
																			: h(
																					'span',
																					{ style: styles.fileMeta },
																					[formatSize(file.size), file.chars === null || file.chars === undefined ? '' : file.chars + ' 字']
																						.filter((part) => part !== '')
																						.join(' · ')
																				),
																		h('span', { style: styles.fileChevron }, '›')
																	)
																);
															})
												),
												(() => {
													const headings = item.headings ?? [];
													if (headings.length > 0) {
														return h(
															'div',
															{ style: { display: 'flex', flexDirection: 'column', gap: 2 } },
															h('div', { style: styles.sectionLabel }, '回答摘要（' + headings.length + ' 节）'),
															headings.map((heading, index) =>
																h(
																	'div',
																	{ key: index + ':' + heading.text, style: styles.headingRow, title: heading.text },
																	h('span', { style: styles.headingMark }, '•'),
																	h('span', { style: styles.headingText }, heading.text)
																)
															)
														);
													}
													// No headings at all: the short preview is the only honest
													// summary left, so keep it rather than showing an empty block.
													if (item.answerPreview === undefined || item.answerPreview === '') return null;
													return h(
														'div',
														{ style: { display: 'flex', flexDirection: 'column', gap: 2 } },
														h('div', { style: styles.sectionLabel }, '回答摘要'),
														h(
															'div',
															{ style: { ...styles.metaValue, whiteSpace: 'pre-wrap', wordBreak: 'break-word', opacity: 0.7 } },
															item.answerPreview + (item.answerChars > 180 ? '…' : '')
														)
													);
												})(),
											)
										: null
								)
							)
				),
				h(
					'div',
					{ style: { ...styles.row, flexWrap: 'nowrap' } },
					h(
						'span',
						{ style: { ...styles.hint, flex: '0 0 auto' }, title: '只勾选一问时按单篇导出，这个选项不产生影响' },
						'整理方式（多选时生效）'
					),
					h('label', { style: { flex: '0 0 auto' } }, h('input', { type: 'radio', checked: mode === 'merge', onChange: () => setMode('merge') }), ' 合并成一篇'),
					h('label', { style: { flex: '0 0 auto' } }, h('input', { type: 'radio', checked: mode === 'split', onChange: () => setMode('split') }), ' 分开成多篇')
				),
				// 本次整理的特殊要求：一句话就能约束产出的 Markdown，不必进设置建预设。
				h(
					'div',
					{ style: { display: 'flex', flexDirection: 'column', gap: 3 } },
					h('span', { style: styles.hint }, '本次要求（可选，会写进提示词）'),
					h('textarea', {
						rows: instructions === '' ? 1 : 3,
						style: { ...styles.input, flex: '0 0 auto', resize: 'vertical', fontSize: 12, background: palette.field, color: palette.text },
						placeholder: '例如：只保留结论和数字，不要代码；每节不超过 3 行；表格改成列表',
						value: instructions,
						onChange: (event) => setInstructions(event.target.value.slice(0, 2000))
					})
				),
				h(
					'div',
					{ style: styles.row },
					h('input', {
						style: styles.input,
						placeholder: '输出目录，例如 D:\\notes',
						value: dir,
						onChange: (event) => setDir(event.target.value)
					}),
					h(
						'button',
						{
							type: 'button',
							style: { ...styles.button, flex: '0 0 auto', padding: '4px 10px' },
							title: '浏览文件夹',
							onClick: async () => {
								try {
									const picked = await pickFolder();
									if (typeof picked === 'string' && picked !== '') {
										setDir(picked);
										setMessage('');
									}
								} catch (failure) {
									setMessage('打开文件夹选择器失败：' + String((failure && failure.message) || failure));
								}
							}
						},
						'...'
					),
					h('button', { type: 'button', style: styles.primary, onClick: run, disabled: ids.length === 0 }, ids.length === 0 ? '执行' : '执行（' + ids.length + ' 问）')				),
				message === '' ? null : h('div', { style: styles.hint }, message),
				(() => {
					const active = tasks.filter((task) => task.status !== '已完成');
					if (active.length === 0) return null;
					return h(
						'div',
						{ style: { display: 'flex', flexDirection: 'column', gap: 6 } },
						active.map((task) =>
							h(
								'div',
								{ key: task.id, style: styles.card },
								h('div', { style: styles.row }, h('span', null, '#' + task.id.toString().slice(-4)), h('span', { style: styles.hint }, task.mode === 'merge' ? '合并' : '分开'), h('span', { style: styles.hint }, 'Q' + task.ids.join(' ')), h('span', { style: { flex: '1 1 auto' } }), h('span', { style: styles.hint }, task.status)),
								h('div', { style: styles.hint }, task.dir),
								h('div', { style: styles.bar }, h('div', { style: styles.barFill(task.percent) }))
							)
						)
					);
				})(),
				bg.filter((item) => item.status !== 'done').length === 0
					? null
					: h(
							'div',
							{ style: { display: 'flex', flexDirection: 'column', gap: 4 } },
							h('div', { style: { ...styles.hint, marginTop: 4 } }, '后台任务'),
							bg
								.filter((item) => item.status !== 'done')
								.slice()
								.reverse()
								.map((item) =>
									h(
										'div',
										{ key: item.id, style: styles.card },
										h(
											'div',
											{ style: styles.row },
											h('span', null, item.id),
											h('span', { style: styles.hint }, item.mode === 'merge' ? '合并' : '分开'),
											h('span', { style: styles.hint }, 'Q' + (item.ids ?? []).join(' ')),
											h('span', { style: { flex: '1 1 auto' } }),
											h('span', { style: styles.hint }, item.status + ' · ' + item.progress + '%'),
											item.model === undefined ? null : h('span', { style: styles.hint }, item.model === 'raw-export' ? '原文导出' : item.model),
											item.message === undefined ? null : h('span', { style: styles.hint }, item.message),
										(item.warnings ?? []).length === 0
											? null
											: h('div', { style: { ...styles.hint, color: 'rgba(255,196,0,.95)' } }, (item.warnings ?? []).join('；'))
										),
										(item.files ?? []).length === 0
											? item.error === undefined
												? null
												: h('div', { style: { ...styles.hint, color: 'salmon' } }, item.error)
											: h('div', { style: { ...styles.hint, wordBreak: 'break-all' } }, (item.files ?? []).join(' / '))
									)
								)
						),				(() => {
					const list = records;
					const act = async (action, id) => {
						try {
							const response = await fetch(API_RECORDS, {
								method: 'POST',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({ action, id })
							});
							const body = await response.json();
							if (response.ok === false) {
								setMessage('记录操作失败：' + String(body.error ?? response.status));
								return;
							}
							if (Array.isArray(body.records)) setRecords(body.records);
							if (action === 'undo') setMessage('已撤销，文件一并删除');
						} catch (failure) {
							setMessage('记录操作失败：' + String((failure && failure.message) || failure));
						}
					};
					return h(
						'div',
						{ style: { display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 auto', minHeight: 120, borderTop: '1px solid rgba(127,127,127,.2)', paddingTop: 6 } },
						h(
							'div',
							{ style: styles.row },
							h('span', { style: { fontSize: 12, fontWeight: 600, opacity: 0.8 } }, 'conclude 记录（' + list.length + '）'),
							h(
								'label',
								{ style: { ...styles.hint, display: 'flex', alignItems: 'center', gap: 4 } },
								h('input', { type: 'checkbox', checked: showArchivedRecords, onChange: () => setShowArchivedRecords((value) => value !== true) }),
								'含已归档'
							),
							h('span', { style: { flex: '1 1 auto' } })
						),
						h(
							'div',
							{ style: { display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 auto', minHeight: 80, overflowY: 'auto' } },
							list.length === 0
								? h('div', { style: { ...styles.hint, padding: '6px 2px' } }, '还没有记录（这条历史存在宿主侧，重启也保留）')
								: list.map((row) =>
										h(
											'div',
											{ key: row.id, style: { ...styles.card, opacity: row.archived ? 0.55 : 0.9 } },
											h(
												'div',
												{ style: styles.row },
												h('span', { style: { fontSize: 12, fontWeight: 600 } }, row.title === '' ? '(无标题)' : row.title),
												h('span', { style: { flex: '1 1 auto' } }),
												row.archived ? h('span', { style: styles.hint }, '已归档') : null
											),
											h(
												'div',
												{ style: styles.hint },
												(row.at === null || row.at === undefined ? '' : formatTime(Date.parse(row.at)) + ' · ') +
													(row.sessionTitle === '' ? String(row.sessionId ?? '').slice(0, 8) : row.sessionTitle) +
													' · ' +
													(row.mode === 'split' ? '分开' : '合并') +
													' Q' +
													(row.ids ?? []).join(' ') +
													(row.status === 'failed' ? ' · 失败' : '')
											),
											h(
												'div',
												{ style: { ...styles.hint, wordBreak: 'break-all' } },
												(row.files ?? []).map((file) => baseName(file)).join('、') || '（无文件）'
											),
											h(
												'div',
												{ style: { display: 'flex', gap: 10, justifyContent: 'flex-end' } },
												h('button', { type: 'button', style: styles.link, onClick: () => act(row.archived ? 'unarchive' : 'archive', row.id) }, row.archived ? '恢复' : '归档'),
												h('button', { type: 'button', style: styles.link, onClick: () => act('undo', row.id) }, '撤销')
											)
										)
									)
						)
					);
				})()
			);
		}

		/** Toolbar button: opens the panel in the right sidebar when that works. */
		function SummaryButton() {
			const report = (text) => {
				const actions = state.lastSessionId === undefined ? undefined : state.inputs.get(state.lastSessionId);
				if (actions !== undefined) {
					try {
						actions.setDraft('[summary] ' + text);
						return;
					} catch {
						// Fall through to the alert below.
					}
				}
				// No composer bridge: the click still has to say what went wrong.
				try {
					window.alert('[summary] ' + text);
				} catch {
					// Ignore: alert is unavailable in a sandboxed frame.
				}
				console.warn('[summary-bridge-panel] ' + text);
			};
			return h(
				'button',
				{
					type: 'button',
					onClick: () => {
						const service = state.sidebarRight;
						if (service === undefined || typeof service.openTab !== 'function') {
							report('右栏服务不可用，请切到左侧「总结」工作台');
							return;
						}
						try {
							service.openTab('summary');
						} catch (error) {
							report('打开右栏失败：' + String((error && error.message) || error));
						}
					},
					style: { padding: '2px 8px', fontSize: 12, borderRadius: 6, border: '1px solid rgba(127,127,127,.45)', background: 'transparent', color: 'inherit', cursor: 'pointer' }
				},
				'总结'
			);
		}

		const inject = ['slots'];

		function apply(ctx) {
			// `sessions` / `uiConversation` / `remote` are read on demand: this panel
			// must still mount when a build omits one of them.
			state.service = (name) => {
				try {
					return typeof ctx.get === 'function' ? ctx.get(name) : undefined;
				} catch {
					return undefined;
				}
			};

			ctx.inject(['sidebarRight'], (scope) => {
				state.sidebarRight = scope.get('sidebarRight');
			});

			ctx.inject(['uiWorkspace'], (scope) => {
				state.uiWorkspace = scope.get('uiWorkspace');
			});

			ctx.inject(['desktopWorkbenches'], (scope) => {
				const service = scope.get('desktopWorkbenches');
				if (service === undefined) return;
				scope.effect(
					() =>
						service.register(
							{
								title: '总结',
								description: '把这次会话里的提问勾选出来，整理成 Markdown 笔记',
								layout: { businessSide: 'right', businessWidth: 0.42 }
							},
							SummaryPanel
						),
					'summary-bridge-panel: workbench panel'
				);
			});

			ctx.inject(['sidebarRightTabs'], (scope) => {
				const tabs = scope.get('sidebarRightTabs');
				if (tabs === undefined) return;
				scope.effect(
					() =>
						tabs.register({
							id: 'summary-bridge-panel/summary',
							kind: 'summary',
							title: () => '总结',
							guide: []
						}),
					'summary-bridge-panel: sidebar tab type'
				);
			});

			ctx.slots.inject('sidebar.right.pane.tab', () =>
				ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'summary-bridge-panel/summary' }, SummaryPanel)
			);

			ctx.slots.inject('conversation.composer.dock', () =>
				ctx.slots.register({ name: 'conversation.composer.dock', id: 'summary-bridge-panel-bridge', order: 9997 }, InputBridge)
			);

			ctx.slots.inject('conversation.input.left', () =>
				ctx.slots.register({ name: 'conversation.input.left', id: 'summary-bridge-panel-button', order: 9998 }, SummaryButton)
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
