import type { Plugin } from "./plugin.js";
import type { Options } from "./types.js";

export type State = {
	/** Plugin instances attached to the element, in installation order. */
	plugins: Plugin[];
	/** Keys of installed plugins (see `keyOf`). */
	installed: Set<any>;
	/** Plugins registered on this element only, via `element.use()`. */
	own: Options[];
	/** Whether the element is currently connected (between create and remove). */
	connected: boolean;
};

const STATE = new WeakMap<object, State>();

export function stateOf(host: object): State {
	let s = STATE.get(host);
	if (!s) {
		s = { plugins: [], installed: new Set(), own: [], connected: false };
		STATE.set(host, s);
	}

	return s;
}
