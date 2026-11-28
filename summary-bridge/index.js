/**
 * Host half of `summary-bridge`.
 *
 * The kernel is deliberately thin: all logic lives in `src/` and is reachable
 * from `bin/cli.js` with no host SDK. This entry only exists so the package can
 * be inserted into the plugin tree by `cordis.patch.yml`.
 *
 * Nothing here is host-specific, and nothing here registers a model-facing
 * tool: the skills under `skills/` teach the agent when to call the CLI.
 */

export const name = 'summary-bridge';

/** No Host service is required. */
export const inject = [];

export function apply() {
	// Intentionally empty: the kernel is pure functions plus a CLI.
}
