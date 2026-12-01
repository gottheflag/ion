import { afterEach, expect, test } from "vitest";
import { Component } from "../src/index.js";
import { Plugin } from "../src/plugin/index.js";

const log: string[] = [];

class Tracker extends Plugin<ElementHost, { label?: string }> {
	count = 0;

	protected override created() {
		this.count++;
		log.push(`created:${this.options?.label ?? "-"}`);
	}

	protected override removed() {
		log.push("removed");
	}
}

class ClassWide extends Plugin {}

class ElementHost extends Component {}

const tag = "ion-test-plugin-element";

if (!customElements.get(tag)) {
	customElements.define(tag, ElementHost);
}

/** Ion's connection lifecycle settles in a microtask. */
const settle = () => Promise.resolve();

afterEach(async () => {
	document.body.replaceChildren();
	await settle();
	log.length = 0;
});

test("element.use() adds a plugin to one element only", async () => {
	const a = document.createElement(tag) as ElementHost;
	const b = document.createElement(tag) as ElementHost;

	document.body.append(a, b);
	await settle();
	a.use(Tracker, { label: "a" });

	expect(log).toEqual([ "created:a" ]);
	expect(a.plugin(Tracker)).toBeInstanceOf(Tracker);
	expect(() => b.plugin(Tracker)).toThrow("not registered");
	expect(a.plugins.map(option => option.plugin)).toContain(Tracker);
	expect(b.plugins.map(option => option.plugin)).not.toContain(Tracker);
});

test("plugin state and options survive removal and reinsertion", async () => {
	const element = document.createElement(tag) as ElementHost;

	element.use(Tracker, { label: "kept" });
	document.body.append(element);
	await settle();

	const instance = element.plugin(Tracker);

	element.remove();
	await settle();
	document.body.append(element);
	await settle();

	expect(element.plugin(Tracker)).toBe(instance);
	expect(instance.count).toBe(2);
	expect(log).toEqual([ "created:kept", "removed", "created:kept" ]);
});

test("plugin() works before the element connects; created() waits for connection", async () => {
	const element = document.createElement(tag) as ElementHost;

	element.use(Tracker, { label: "early" });

	const instance = element.plugin(Tracker);

	expect(log).toEqual([]);

	document.body.append(element);
	await settle();

	expect(element.plugin(Tracker)).toBe(instance);
	expect(log).toEqual([ "created:early" ]);
});

test("unuse() removes an element plugin and runs removed() when connected", async () => {
	const element = document.createElement(tag) as ElementHost;

	document.body.append(element);
	await settle();
	element.use(Tracker);

	expect(element.unuse(Tracker)).toBe(true);
	expect(log).toEqual([ "created:-", "removed" ]);
	expect(() => element.plugin(Tracker)).toThrow("not registered");
	expect(element.unuse(Tracker)).toBe(false);
});

test("a plugin already registered on the class is not added twice", async () => {
	ElementHost.use(ClassWide);

	const element = document.createElement(tag) as ElementHost;

	document.body.append(element);
	await settle();

	const instance = element.plugin(ClassWide);

	element.use(ClassWide);

	expect(element.plugin(ClassWide)).toBe(instance);
	expect(element.unuse(ClassWide)).toBe(false);
	expect(element.plugin(ClassWide)).toBe(instance);
});
