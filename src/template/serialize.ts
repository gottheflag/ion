import type { Result } from "./types.js";
import { escapeHtml } from "../utils.js";

/**
 * Where an interpolated value lands in the surrounding markup.
 *
 * - `text`: element content or a comment.
 * - `quoted`: inside a `"..."` or `'...'` attribute value.
 * - `unquoted-start`: right after `name=`, where an unquoted value begins.
 * - `unquoted`: in the middle of an unquoted attribute value.
 * - `tag`: inside a tag but not in a value (tag name or attribute names).
 *
 * @internal
 */
export type Slot =
	| "text"
	| "quoted"
	| "unquoted-start"
	| "unquoted"
	| "tag";

/**
 * A tiny HTML tokenizer that only tracks what an interpolation needs to know.
 * It runs over the static strings of a template once and is cached per
 * template (the `strings` array is the same object on every call).
 */
const State = {
	Data: 0,
	TagOpen: 1,
	TagName: 2,
	BeforeAttrName: 3,
	AttrName: 4,
	AfterAttrName: 5,
	BeforeAttrValue: 6,
	AttrValueDouble: 7,
	AttrValueSingle: 8,
	AttrValueUnquoted: 9,
	Comment: 10,
	RawText: 11,
} as const;

type State = typeof State[keyof typeof State];

type Scan = {
	state: State;
	/** Tag currently open (lowercase), used to find the end of raw-text elements. */
	tag: string;
	/** Raw-text element whose closing tag ends `RawText` (`script`, `style`, ...). */
	raw: string;
};

const RAW_TEXT = new Set([ "script", "style", "textarea", "title" ]);
const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";

function advance(scan: Scan, chunk: string): void {
	let i = 0;

	while (i < chunk.length) {
		const c = chunk[ i ];

		switch (scan.state) {
			case State.Data:
				if (c === "<") {
					if (chunk.startsWith("<!--", i)) {
						scan.state = State.Comment;
						i += 4;
						continue;
					}

					scan.state = State.TagOpen;
					scan.tag = "";
				}
				break;

			case State.RawText: {
				const close = "</" + scan.raw;
				const at = chunk.toLowerCase().indexOf(close, i);

				if (at < 0) return;

				scan.state = State.TagOpen;
				scan.tag = "";
				i = at + 1;
				continue;
			}

			case State.Comment: {
				const end = chunk.indexOf("-->", i);

				if (end < 0) return;

				scan.state = State.Data;
				i = end + 3;
				continue;
			}

			case State.TagOpen:
				if (c === "/" || c === "!" || c === "?" || /[a-zA-Z]/.test(c)) {
					scan.state = State.TagName;
					scan.tag = c === "/" ? "/" : c.toLowerCase();
				} else {
					scan.state = State.Data;
					continue;
				}
				break;

			case State.TagName:
				if (isSpace(c)) scan.state = State.BeforeAttrName;
				else if (c === ">") endTag(scan);
				else if (c === "/") scan.state = State.BeforeAttrName;
				else scan.tag += c.toLowerCase();
				break;

			case State.BeforeAttrName:
				if (c === ">") endTag(scan);
				else if (!isSpace(c) && c !== "/") scan.state = State.AttrName;
				break;

			case State.AttrName:
				if (c === "=") scan.state = State.BeforeAttrValue;
				else if (c === ">") endTag(scan);
				else if (isSpace(c)) scan.state = State.AfterAttrName;
				else if (c === "/") scan.state = State.BeforeAttrName;
				break;

			case State.AfterAttrName:
				if (c === "=") scan.state = State.BeforeAttrValue;
				else if (c === ">") endTag(scan);
				else if (c === "/") scan.state = State.BeforeAttrName;
				else if (!isSpace(c)) scan.state = State.AttrName;
				break;

			case State.BeforeAttrValue:
				if (c === "\"") scan.state = State.AttrValueDouble;
				else if (c === "'") scan.state = State.AttrValueSingle;
				else if (c === ">") endTag(scan);
				else if (!isSpace(c)) scan.state = State.AttrValueUnquoted;
				break;

			case State.AttrValueDouble:
				if (c === "\"") scan.state = State.BeforeAttrName;
				break;

			case State.AttrValueSingle:
				if (c === "'") scan.state = State.BeforeAttrName;
				break;

			case State.AttrValueUnquoted:
				if (isSpace(c)) scan.state = State.BeforeAttrName;
				else if (c === ">") endTag(scan);
				break;
		}

		i++;
	}
}

function endTag(scan: Scan): void {
	scan.state = RAW_TEXT.has(scan.tag) ? State.RawText : State.Data;
	scan.raw = scan.tag;
}

function slotOf(state: State): Slot {
	switch (state) {
		case State.Data:
		case State.Comment:
		case State.RawText:
			return "text";
		case State.AttrValueDouble:
		case State.AttrValueSingle:
			return "quoted";
		case State.BeforeAttrValue:
			return "unquoted-start";
		case State.AttrValueUnquoted:
			return "unquoted";
		default:
			return "tag";
	}
}

const SLOTS = new WeakMap<TemplateStringsArray, readonly Slot[]>();

/**
 * Classifies every interpolation point of a template. Cached per template.
 *
 * @internal
 */
export function slotsOf(strings: TemplateStringsArray): readonly Slot[] {
	let slots = SLOTS.get(strings);

	if (slots) return slots;

	const scan: Scan = { state: State.Data, tag: "", raw: "" };
	const out: Slot[] = [];

	for (let i = 0; i < strings.length - 1; i++) {
		advance(scan, strings[ i ]);

		const slot = slotOf(scan.state);
		out.push(slot);

		// A value that opens an unquoted attribute value is written quoted, so the
		// tokenizer continues after a complete attribute.
		if (slot === "unquoted-start") {
			const next = strings[ i + 1 ];

			scan.state =
				next.length === 0 || isSpace(next[ 0 ]) || next[ 0 ] === ">" || next[ 0 ] === "/"
					? State.BeforeAttrName
					: State.AttrValueUnquoted;
		}
	}

	slots = out;
	SLOTS.set(strings, slots);

	return slots;
}

export function serialize(result: Result): string {
	const { strings, values } = result;
	const slots = slotsOf(strings);

	let output = "";

	for (let i = 0; i < strings.length; i++) {
		output += strings[ i ];

		if (i < values.length) {
			output += serializeValue(values[ i ], slots[ i ], strings[ i + 1 ]);
		}
	}

	return output;
}

/** Characters that end or reshape an unquoted attribute value, as character references. */
const UNQUOTED_ESCAPES: Record<string, string> = {
	" ": "&#32;",
	"\t": "&#9;",
	"\n": "&#10;",
	"\r": "&#13;",
	"\f": "&#12;",
	"=": "&#61;",
	"`": "&#96;"
};

function escapeUnquoted(text: string): string {
	return escapeHtml(text).replace(/[ \t\n\r\f=`]/g, c => UNQUOTED_ESCAPES[ c ]);
}

/** Attribute names as written in markup: no whitespace, quotes, `<`, `>`, `/`, `=` or backticks. */
const NAME_LIST = /^[^\s"'<>/=`]+(?:\s+[^\s"'<>/=`]+)*$/;

function serializeValue(value: unknown, slot: Slot, next: string): string {
	if (value == null || typeof value === "boolean") {
		// Keep an empty unquoted value from swallowing the next attribute.
		return slot === "unquoted-start" && startsAttributeBoundary(next) ? "\"\"" : "";
	}

	if (Array.isArray(value)) {
		if (slot === "text") {
			return value.map(item => serializeValue(item, slot, next)).join("");
		}

		return serializePrimitive(value.map(item => primitiveText(item, slot)).join(""), slot, next);
	}

	if (isResult(value)) {
		if (slot !== "text") {
			throw new TypeError(
				"[ION::TEMPLATE] A template can only be interpolated as element content, not inside a tag or attribute."
			);
		}

		return serialize(value);
	}

	return serializePrimitive(primitiveText(value, slot), slot, next);
}

function primitiveText(value: unknown, slot: Slot): string {
	if (value == null || typeof value === "boolean") return "";

	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "bigint"
	) {
		return String(value);
	}

	if (Array.isArray(value)) {
		return value.map(item => primitiveText(item, slot)).join("");
	}

	throw new TypeError(
		`[ION::TEMPLATE] Unsupported interpolation value${slot === "text" ? "" : " in an attribute"}: ${describeValue(value)}`
	);
}

function serializePrimitive(text: string, slot: Slot, next: string): string {
	switch (slot) {
		case "text":
		case "quoted":
			return escapeHtml(text);

		case "unquoted-start":
			// Quote the value so it can never end early or add attributes.
			return startsAttributeBoundary(next)
				? `"${escapeHtml(text)}"`
				: escapeUnquoted(text);

		case "unquoted":
			return escapeUnquoted(text);

		case "tag":
			if (text === "" || NAME_LIST.test(text)) return text;

			throw new TypeError(
				`[ION::TEMPLATE] Only attribute names can be interpolated inside a tag; got ${JSON.stringify(text)}. ` +
				"Write the value inside an attribute instead, e.g. title=\"${value}\"."
			);
	}
}

/** Whether the static text after a value starts a new attribute or ends the tag. */
function startsAttributeBoundary(next: string): boolean {
	return next.length === 0 || isSpace(next[ 0 ]) || next[ 0 ] === ">" || next[ 0 ] === "/";
}

function isResult(value: unknown): value is Result {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	const candidate = value as Partial<Result>;

	return (
		Array.isArray(candidate.strings) &&
		Array.isArray(candidate.values)
	);
}

function describeValue(value: unknown): string {
	if (typeof value === "function") return "function";
	if (typeof value === "symbol") return "symbol";

	return Object.prototype.toString.call(value);
}
