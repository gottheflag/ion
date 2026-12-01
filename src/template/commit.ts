import { reconcile } from "./reconcile.js";
import { serialize } from "./serialize.js";
import type { Result } from "./types.js";

/**
 * Last markup per render root. When a render produces exactly the same markup
 * as the previous one, a parsed copy is kept and cloned for later identical
 * renders instead of parsing the string again. A render with new markup parses
 * once and uses the result directly, so changed renders pay no extra cost.
 */
const LAST = new WeakMap<
	ShadowRoot,
	{ html: string; parsed: HTMLTemplateElement | null }
>();

function parse(
	html: string,
	root: ShadowRoot
): HTMLTemplateElement {
	/**
	 * By using `ownerDocument` here, we create the template in the same
	 * document as the root, which is important for the reconciliation
	 * algorithm to work correctly.
	 *
	 * ---
	 *
	 * #### Example:
	 * root = the shadow root \
	 * ownerDocument = the document that contains the shadow root.. \
	 *   can be an `iframe` or `document` depending on the context.
	 */
	const template = root.ownerDocument.createElement("template");

	template.innerHTML = html;

	return template;
}

export function commit(
	result: Result,
	root: ShadowRoot
): void {
	const html = serialize(result);
	const last = LAST.get(root);

	if (
		!last ||
		last.html !== html ||
		(last.parsed && last.parsed.ownerDocument !== root.ownerDocument)
	) {
		LAST.set(root, { html, parsed: null });
		reconcile(root, parse(html, root).content);

		return;
	}

	last.parsed ??= parse(html, root);

	reconcile(
		root,
		last.parsed.content.cloneNode(true) as DocumentFragment
	);
}
