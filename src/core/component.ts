import { type Options as ComponentOptions, OPTIONS as OPTIONS_SYMBOL } from "./options.js";
import { toKebabCase } from "../utils.js";
import { run as runHook } from "../hook/hook.js";
import type { Name as HookName } from "../hook/types.js";
import { commitTemplate, type TemplateResult } from "../template/index.js";
import { Lifecycle } from "@gottheflag/lifecycle";
import type {
	DetailForEvent,
	EventName,
	Events,
	ExplicitEventTarget,
	ListenerOptions
} from "../event/index.js";
import {
	styleSheets,
	type Styles
} from "./styles.js";
import {
	attachForm,
	captureDefaultValue,
	resetDefaultValue,
	syncForm,
	type FormController,
	type FormRestoreMode,
	type FormState,
	type FormValueSource
} from "./form.js";
import type {
	Api as PluginApi,
	Ctor as PluginCtor,
	Options as PluginOptions,
	OptionsOf
} from "../plugin/types.js";

import { pluginRuntime } from "./plugin-bridge.js";

/**
 * `HTMLElement` in the browser; an inert stand-in where it doesn't exist
 * (server rendering, Node tooling), so importing Ion never throws. Elements
 * can still only be created where the DOM exists.
 *
 * Module-local, but not marked internal: `Component`'s emitted declaration
 * extends it, so `stripInternal` has to keep it in the `.d.ts`.
 */
const ElementBase: typeof HTMLElement =
	typeof HTMLElement === "undefined"
		? (function ElementStub() {} as unknown as typeof HTMLElement)
		: HTMLElement;

/**
 * Base class for components.
 *
 * @remarks
 * This class is not meant to be used directly.
 * Instead, extend this class and use the decorators to define the component.
 */
export abstract class Component extends ElementBase implements Events {
	protected readonly options: ComponentOptions | undefined;

	#form?: FormController;

	constructor() {
		super();

		this.options = (this.constructor as any)[ OPTIONS_SYMBOL ] as ComponentOptions | undefined;

		if (this.options?.form === true) {
			this.#form =
				attachForm(this);
		}

		this.runHook("before:init");

		this.root = this.attachShadow({
			mode: this.options?.root?.mode ?? "open",
			...this.options?.root
		});

		this.#applyStyles();

		this.runHook("after:init");
	}

	/**
	 * Shadow root of the component.
	 *
	 * ---
	 * @example
	 * this.root.innerHTML = `<h1>Hello World</h1>`;
	 */
	protected readonly root: ShadowRoot;

	/**
	 * Whether this component was registered with native form association.
	 *
	 * Use this for generic code and plugins before reading `formControl`.
	 */
	get hasFormControl(): boolean {
		return this.#form !== undefined;
	}

	/**
	 * Native form-control API for a form-associated component.
	 *
	 * @throws When the component was not registered with `form: true`.
	 */
	get formControl(): FormController {
		if (!this.#form) {
			throw new Error(
				"[ION::FORM] This component is not form-associated. Register it with { form: true }."
			);
		}

		return this.#form;
	}

	/**
	 * Value submitted by a form-associated component.
	 *
	 * @remarks
	 * The default implementation uses a `value` property when one exists.
	 * Strings are submitted directly; numbers and bigints are serialized to
	 * strings. File and FormData values pass through unchanged. Components
	 * with another representation should override this getter.
	 */
	protected get formValue(): FormValueSource {
		if (!("value" in this)) {
			return null;
		}

		return (
			this as HTMLElement & {
				value: FormValueSource;
			}
		).value;
	}

	/**
	 * Styles applied to the component.
	 *
	 * @remarks
	 * Styles are applied to the component's shadow root.
	 *
	 * ---
	 * @example
	 * sheet = new CSSStyleSheet();
	 * sheet.replaceSync(`
	 *   h1 {
	 *     color: red;
	 *   }
	 * `);
	 *
	 * static styles = [
	 *   "h1 { color: red; }",
	 *   `
	 *     h1 {
	 *       color: red;
	 *     }
	 *   `,
	 *   sheet
	 * ];
	 */
	protected static styles:
		| string
		| CSSStyleSheet
		| (string | CSSStyleSheet)[] = "";

	/**
	 * Is the component queued for rendering?
	 *
	 * @remarks
	 * Prevent multiple render requests.
	 * @internal
	 */
	private _renderQueued = false;

	/**
	 * Is the component ready?
	 */
	protected isReady = false;

	#lifecycle = new Lifecycle();
	#disconnectPending = false;

	#applyStyles(): void {
		const stylesDef =
			(this.constructor as typeof Component)
				.styles as Styles;

		this.root.adoptedStyleSheets =
			styleSheets(
				this.root.ownerDocument,
				this.constructor,
				stylesDef
			);
	}

	/**
	 * Renders the component.
	 *
	 * @remarks
	 * - Called automatically when the component is connected to the DOM.
	 * - Re-called automatically via internal mechanisms.
	 * - You **never** need to call this method manually (use `requestRender` instead).
	 *
	 * @see {@link Component.requestRender | requestRender}
	 *
	 * ---
	 * @example
	 * protected render() {
	 *   return html`<h1>${this.count}</h1>`;
	 * }
	 */
	protected render?(): TemplateResult | null;

	/**
	 * Queue requests to render the component.
	 *
	 * Safe to call multiple times (eventually a single request will be made).
	 * Form-associated components synchronize `formValue` immediately on every
	 * connected request, even when a render is already queued.
	 *
	 * ---
	 * @example
	 * this.var++;
	 * requestRender();
	 */
	protected requestRender() {
		if (!this.isConnected) return;

		if (!this._renderQueued) {
			this._renderQueued = true;

			queueMicrotask(() => {
				this._renderQueued = false;

				if (!this.isConnected) return;

				try {
					this.runHook("before:render");

					const result = this.render?.();
					if (result) {
						commitTemplate(result, this.root);
					}

					this.runHook("after:render");

					if (!this.isReady) {
						this.isReady = true;

						this.runHook("before:ready");
						this.ready?.();
						this.runHook("after:ready");
					}
				} catch (err) {
					console.error(`[ION::RENDER] <${this.localName}>`, err);
				}
			});
		}

		syncForm(this);
	}

	/**
	 * Lifecycle hook called when the component is inserted into the DOM.
	 */
	protected created?(): void;
	connectedCallback() {
		if (this.#disconnectPending) {
			this.#disconnectPending = false;
			this.requestRender();
			return;
		}

		if (this.#lifecycle.destroyed) {
			this.#lifecycle = new Lifecycle();
		}

		this.runHook("before:create");

		captureDefaultValue(this);

		this.created?.();
		this.runHook("after:create");

		this.requestRender();
	}

	/**
	 * Lifecycle hook called when the component is ready.
	 */
	protected ready?(): void;

	/**
	 * Lifecycle hook called when the component is removed from the DOM.
	 */
	protected removed?(): void;
	disconnectedCallback() {
		this.#disconnectPending = true;

		queueMicrotask(() => {
			if (!this.#disconnectPending || this.isConnected) return;

			this.#disconnectPending = false;
			this.#lifecycle.destroy();

			this.runHook("before:remove");
			this.removed?.();
			this.runHook("after:remove");
		});
	}

	/**
	 * Lifecycle hook called when the component is adopted.
	 *
	 * @remarks
	 * Moved to another document (e.g. iframe).
	 */
	protected adopted?(oldDoc: Document, newDoc: Document): void;
	adoptedCallback(oldDoc: Document, newDoc: Document) {
		this.#applyStyles();

		this.runHook("before:adopted", oldDoc, newDoc);
		this.adopted?.(oldDoc, newDoc);
		this.runHook("after:adopted", oldDoc, newDoc);
	}

	/** Called when a form-associated component becomes associated with a form. */
	protected formAssociated?(form: HTMLFormElement | null): void;
	formAssociatedCallback(form: HTMLFormElement | null) {
		this.formAssociated?.(form);
	}

	/** Called when native form semantics enable or disable the component. */
	protected formDisabled?(disabled: boolean): void;
	formDisabledCallback(disabled: boolean) {
		this.formDisabled?.(disabled);
	}

	/**
	 * Called when the owning form is reset.
	 *
	 * @remarks
	 * Ion restores the initial `value` property first when one exists, then
	 * invokes this hook for any additional component-specific reset work.
	 */
	protected formReset?(): void;
	formResetCallback() {
		resetDefaultValue(this);
		this.formReset?.();
		syncForm(this);
	}

	/** Called when the browser restores form state. */
	protected formRestore?(
		state: FormState,
		mode: FormRestoreMode
	): void;
	formStateRestoreCallback(
		state: FormState,
		mode: FormRestoreMode
	) {
		this.formRestore?.(
			state,
			mode
		);

		syncForm(this);
	}

	/**
	 * Lifecycle hook called when an attribute is changed.
	 *
	 * @param name The name of the attribute that changed.
	 * @param oldValue The previous value of the attribute.
	 * @param newValue The new value of the attribute.
	 *
	 * ---
	 * @example
	 * setAttribute("value", "xyz");
	 */
	protected attributeChanged?(name: string, oldValue: string | null, newValue: string | null): void;
	attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null) {
		this.runHook("before:attribute:change", name, oldValue, newValue);
		this.attributeChanged?.(name, oldValue, newValue);
		this.runHook("after:attribute:change", name, oldValue, newValue);
	}

	get on(): Events[ "on" ] {
		return this.#on;
	}

	#on(
		typeOrTarget: EventName | ExplicitEventTarget,
		typeOrListener: EventName | ((...args: any[]) => any),
		listenerOrOptions?: ((...args: any[]) => any) | ListenerOptions,
		options?: ListenerOptions
	): () => void {
		let target: EventTarget;
		let type: string;
		let handler: EventListener;
		let opts: ListenerOptions;

		if (typeof typeOrTarget !== "string") {
			target = typeOrTarget;
			type = typeOrListener as string;

			const listener =
				listenerOrOptions as (
					event: Event,
					target: EventTarget
				) => any;

			handler = (event: Event) => {
				listener(event, typeOrTarget);
			};

			opts = options;
		} else if (typeof typeOrListener === "string") {
			target = this.root;
			type = typeOrTarget;

			const selector = typeOrListener;
			const listener =
				listenerOrOptions as (
					event: Event,
					matched: Element
				) => any;

			handler = (event: Event) => {
				const source = event.target;

				if (!(source instanceof Element)) return;

				const match = source.closest(selector);
				if (!match) return;

				listener(event, match);
			};

			opts = options;
		} else {
			target = this;
			type = typeOrTarget;
			handler = typeOrListener as EventListener;
			opts = listenerOrOptions as ListenerOptions;
		}

		target.addEventListener(type, handler, opts);

		return this.#lifecycle.defer(() => {
			target.removeEventListener(type, handler, opts);
		});
	}

	/**
	 * Emits a custom event.
	 *
	 * @default
	 * - `bubbles`: true
	 *   - Event travels up the DOM tree.
	 * - `composed`: true
	 *   - Event can be listened to outside the component.
	 * - `cancelable`: false
	 *   - Default event cannot be prevented.
	 *
	 * @param type Event type.
	 * @param detail Event details.
	 * @param options Event options.
	 * @returns The custom event.
	 *
	 * ---
	 * @example
	 * this.emit("message", { text: "Hello World" });
	 */
	emit<K extends string>(
		type: K,
		detail?: DetailForEvent<K>,
		options: Partial<CustomEventInit<DetailForEvent<K>>> = {}
	): CustomEvent<DetailForEvent<K>> {
		const event = new CustomEvent<DetailForEvent<K>>(type, {
			detail,
			bubbles: options.bubbles ?? true,
			composed: options.composed ?? true,
			cancelable: options.cancelable ?? false,
			...options,
		});

		this.runHook("before:event:emit", type, event);
		this.dispatchEvent(event);
		this.runHook("after:event:emit", type, event);

		return event;
	}

	/**
	 * Queries the first matching child element inside the render root.
	 *
	 * @param selector Selector to a child element.
	 * @returns The first child element that matches the selector, or null if not found.
	 *
	 * ---
	 * @example
	 * this.$("#btn"); // <button id="btn">
	 */
	$<T extends Element = Element>(selector: string): T | null {
		return this.root.querySelector(selector) as T | null;
	}

	/**
	 * Queries all matching child elements inside the render root.
	 *
	 * @param selector Selector to child elements.
	 * @returns The child elements that match the selector, or an empty array if not found.
	 *
	 * ---
	 * @example
	 * this.$$("li"); // [<li>, <li>, ...]
	 */
	$$<T extends Element = Element>(selector: string): NodeListOf<T> {
		return this.root.querySelectorAll(selector) as NodeListOf<T>;
	}

	/**
	 * Gets or sets an attribute.
	 *
	 * @param name Attribute name.
	 * @param value Attribute value.
	 * @returns Attribute value if no value is provided, otherwise nothing.
	 *
	 * ---
	 * @example
	 * this.attr("value"); // returns "xyz"
	 *
	 * @example
	 * this.attr("value", "xyz"); // `value="xyz"`
	 *
	 * @example
	 * this.attr("disabled", true); // `disabled`
	 *
	 * @example
	 * this.attr("hidden", false); // attribute removed
	 */
	attr(name: string): string | null;

	/** @overload */
	attr(
		name: string,
		value: string | number | boolean | null | undefined
	): void;

	/** @overload */
	attr(
		name: string,
		value?: string | number | boolean | null | undefined
	): string | null | void {
		name = toKebabCase(name);

		if (arguments.length === 1) return this.getAttribute(name);

		if (value === false || value == null) {
			this.removeAttribute(name);
		} else if (value === true) {
			this.setAttribute(name, "");
		} else {
			this.setAttribute(name, String(value));
		}
	}

	protected runHook(name: HookName, ...args: any[]) {
		runHook(this, name, ...args);
	}

	/**
	 * Registers a plugin on this component class.
	 *
	 * @remarks
	 * The plugin applies to every element of this class (and its subclasses),
	 * including elements created later. Elements that are already connected
	 * receive it immediately. To add a plugin to a single element, use the
	 * instance method {@link Component.use | element.use()}.
	 *
	 * ---
	 * @example
	 * Panel.use(MetricsPlugin, { interval: 1000 });
	 */
	static use<
		P extends PluginCtor<any, any>
	>(
		plugin: P,
		options?: OptionsOf<P>
	) {
		const runtime =
			pluginRuntime();

		if (
			runtime.has(this, plugin)
		) {
			console.warn(
				`Plugin <${plugin.name}> is already installed on <${this.name}>.`
			);

			return this;
		}

		runtime.register(
			this,
			plugin,
			options
		);

		return this;
	}

	/**
	 * Adds a plugin to this element only.
	 *
	 * @remarks
	 * Other elements of the same class are not affected. If the element is
	 * connected, the plugin is created right away; otherwise it is created when
	 * the element connects. The plugin and its options stay attached when the
	 * element is removed and inserted again.
	 *
	 * ---
	 * @example
	 * document.querySelector("my-panel").use(MetricsPlugin, { interval: 500 });
	 */
	use<
		P extends PluginCtor<any, any>
	>(
		plugin: P,
		options?: OptionsOf<P>
	): this {
		if (
			!pluginRuntime().use(
				this,
				plugin,
				options
			)
		) {
			console.warn(
				`Plugin <${plugin.name}> is already installed on <${this.localName}>.`
			);
		}

		return this;
	}

	/**
	 * Removes a plugin that was added to this element with
	 * {@link Component.use | element.use()}.
	 *
	 * @remarks
	 * Plugins registered on the class with `Component.use()` are not removed.
	 *
	 * @returns Whether a plugin was removed.
	 */
	unuse<
		P extends PluginCtor<any, any>
	>(
		plugin: P
	): boolean {
		return pluginRuntime().unuse(
			this,
			plugin
		);
	}

	/**
	 * Returns the plugin instance attached to this element.
	 *
	 * @remarks
	 * Works before the element connects, so a plugin can be configured early;
	 * its `created()` hook still runs when the element connects.
	 *
	 * @throws When the plugin is not registered on the class or the element.
	 */
	plugin<
		P extends PluginCtor<any, any>
	>(
		plugin: P
	): PluginApi<P> {
		return pluginRuntime().get(
			this,
			plugin
		) as PluginApi<P>;
	}

	/**
	 * Plugins that apply to this element: the class plugins, then the plugins
	 * added to this element with `use()`.
	 */
	get plugins(): PluginOptions[] {
		return pluginRuntime().list(
			this
		) as PluginOptions[];
	}
}
