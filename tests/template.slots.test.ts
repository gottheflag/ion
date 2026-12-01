import { expect, test } from "vitest";

import {
	commitTemplate,
	html
} from "../src/template/index.js";

function render(
	result: ReturnType<typeof html>,
	root?: ShadowRoot
): ShadowRoot {
	const target = root ?? document.createElement("div").attachShadow({ mode: "open" });

	commitTemplate(result, target);

	return target;
}

const payload = `x onmouseover=alert(1) data-y="z"`;

test("unquoted attribute values cannot add attributes", () => {
	const root = render(html`<div title=${payload}></div>`);
	const element = root.querySelector("div")!;

	expect(element.getAttribute("title")).toBe(payload);
	expect(element.hasAttribute("onmouseover")).toBe(false);
	expect(element.attributes.length).toBe(1);
});

test("values in the middle of an unquoted value stay inside it", () => {
	const root = render(html`<div class=a-${payload}-b id="k"></div>`);
	const element = root.querySelector("div")!;

	expect(element.getAttribute("class")).toBe(`a-${payload}-b`);
	expect(element.getAttribute("id")).toBe("k");
	expect(element.attributes.length).toBe(2);
});

test("empty unquoted values do not swallow the next attribute", () => {
	const root = render(html`<div title=${null} id="k"></div>`);
	const element = root.querySelector("div")!;

	expect(element.getAttribute("title")).toBe("");
	expect(element.getAttribute("id")).toBe("k");
});

test("attribute names can be interpolated inside a tag, anything else throws", () => {
	const root = render(html`<input ${"disabled"} ${false}>`);

	expect(root.querySelector("input")!.disabled).toBe(true);
	expect(() => render(html`<input ${"onfocus=alert(1)"}>`)).toThrow(TypeError);
	expect(() => render(html`<input ${`"><img src=x>`}>`)).toThrow(TypeError);
});

test("templates can only be interpolated as content", () => {
	expect(() => render(html`<div title="${html`<b>x</b>`}"></div>`)).toThrow(TypeError);

	const root = render(html`<p>${html`<b>x</b>`}${[ html`<i>y</i>`, "<u>" ]}</p>`);

	expect(root.querySelector("p")!.innerHTML).toBe("<b>x</b><i>y</i>&lt;u&gt;");
});

test("comments and raw-text elements keep interpolations as text", () => {
	const root = render(html`<div><!-- ${"--><img src=x>"} --><textarea>${"</textarea><img src=x>"}</textarea></div>`);

	expect(root.querySelector("img")).toBeNull();
	expect(root.querySelector("textarea")!.value).toBe("</textarea><img src=x>");
});

test("identical renders reuse the parsed markup and keep nodes", () => {
	const root = document.createElement("div").attachShadow({ mode: "open" });
	const view = (text: string) => html`<p>${text}</p>`;

	render(view("a"), root);

	const p = root.querySelector("p");

	render(view("a"), root);
	render(view("a"), root);

	expect(root.querySelector("p")).toBe(p);

	render(view("b"), root);

	expect(root.querySelector("p")).toBe(p);
	expect(p!.textContent).toBe("b");
});

test("form controls follow template changes after user edits", () => {
	const root = document.createElement("div").attachShadow({ mode: "open" });
	const view = (value: string, checked: boolean, selected: string, text: string) => html`
		<input value="${value}">
		<input type="checkbox" ${checked ? "checked" : ""}>
		<select><option value="a" ${selected === "a" ? "selected" : ""}>a</option><option value="b" ${selected === "b" ? "selected" : ""}>b</option></select>
		<textarea>${text}</textarea>
	`;

	render(view("one", false, "a", "first"), root);

	const [ input, box ] = Array.from(root.querySelectorAll("input"));
	const select = root.querySelector("select")!;
	const area = root.querySelector("textarea")!;

	// User edits.
	input!.value = "typed";
	box!.checked = true;
	select.value = "b";
	area.value = "edited";

	// A render that changes nothing leaves the user's state alone.
	render(view("one", false, "a", "first"), root);

	expect(input!.value).toBe("typed");
	expect(box!.checked).toBe(true);
	expect(select.value).toBe("b");
	expect(area.value).toBe("edited");

	// A render that changes the parts pushes them through.
	render(view("two", true, "a", "second"), root);

	expect(input!.value).toBe("two");
	expect(box!.checked).toBe(true);
	expect(area.value).toBe("second");

	render(view("two", false, "b", "second"), root);
	render(view("two", false, "a", "second"), root);

	expect(box!.checked).toBe(false);
	expect(select.value).toBe("a");
});
