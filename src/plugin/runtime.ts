import type { Component } from "../core/component.js";
import type {
	Api,
	Ctor,
	Options
} from "./types.js";
import { keyOf } from "./utils.js";
import { stateOf } from "./state.js";
import {
	hook,
	run as runHook
} from "../hook/hook.js";

const REGISTRY =
	new WeakMap<
		object,
		Options[]
	>();

const LIVE =
	new WeakMap<
		object,
		Set<Component>
	>();

function registryOf(
	ctor: object
): Options[] {
	let list =
		REGISTRY.get(ctor);

	if (!list) {
		list = [];
		REGISTRY.set(
			ctor,
			list
		);
	}

	return list;
}

function liveOf(
	ctor: object
): Set<Component> {
	let set =
		LIVE.get(ctor);

	if (!set) {
		set = new Set();
		LIVE.set(
			ctor,
			set
		);
	}

	return set;
}

function componentClasses(
	ctor: any
): object[] {
	const classes: object[] = [];

	while (
		typeof ctor === "function" &&
		typeof HTMLElement !== "undefined" &&
		ctor.prototype instanceof HTMLElement
	) {
		classes.push(ctor);
		ctor = Object.getPrototypeOf(ctor);
	}

	return classes;
}

export class Runtime {
	/**
	 * Track a connected instance.
	 * 
	 * @param instance The component instance to attach the plugin to.
	 */
	static track(
		instance: Component
	) {
		for (
			const ctor of
				componentClasses(
					instance.constructor
				)
		) {
			liveOf(ctor)
				.add(instance);
		}
	}

	/**
	 * Untrack a connected instance.
	 *
	 * @remarks
	 * Called automatically by the component when it is disconnected.
	 * 
	 * @param instance The component instance to detach the plugin from.
	 */
	static untrack(
		instance: Component
	) {
		for (
			const ctor of
				componentClasses(
					instance.constructor
				)
		) {
			liveOf(ctor)
				.delete(instance);
		}
	}

	/**
	 * Register a plugin on a component class.
	 * 
	 * @param ctor The component constructor.
	 * @param plugin The plugin constructor
	 * @param options The plugin options.
	 * @returns 
	 */
	static register(
		ctor: object,
		plugin: Ctor,
		options?: any
	) {
		const list =
			registryOf(ctor);

		const key =
			keyOf(plugin);

		if (
			!list.some(
				option =>
					keyOf(option.plugin) === key
			)
		) {
			list.push({
				plugin,
				options
			});
		}

		for (
			const instance of
				liveOf(ctor)
		) {
			installLate(instance, plugin);
		}

		return ctor;
	}

	/**
	 * Registers a plugin on one element only.
	 *
	 * @param host The element.
	 * @param plugin The plugin constructor.
	 * @param options The plugin options.
	 * @returns Whether the plugin was added (`false` if it was already present).
	 */
	static use(
		host: Component,
		plugin: Ctor,
		options?: any
	): boolean {
		const key =
			keyOf(plugin);

		const state =
			stateOf(host);

		if (
			state.installed.has(key) ||
			Runtime.collect(host.constructor).some(option => keyOf(option.plugin) === key) ||
			state.own.some(option => keyOf(option.plugin) === key)
		) {
			return false;
		}

		state.own.push({
			plugin,
			options
		});

		if (state.connected) {
			installLate(host, plugin);
		}

		return true;
	}

	/**
	 * Remove a plugin that was registered on this element with `use()`.
	 *
	 * @returns Whether a plugin was removed.
	 */
	static unuse(
		host: Component,
		plugin: Ctor
	): boolean {
		const key =
			keyOf(plugin);

		const state =
			stateOf(host);

		const index =
			state.own.findIndex(option => keyOf(option.plugin) === key);

		if (index < 0) {
			return false;
		}

		state.own.splice(index, 1);

		const at =
			state.plugins.findIndex(current => keyOf(current.constructor as Ctor) === key);

		if (at >= 0) {
			const [ instance ] =
				state.plugins.splice(at, 1);

			state.installed.delete(key);

			if (state.connected) {
				runHook(host, "before:plugin:uninstall", plugin);
				(instance as any).removed?.();
				runHook(host, "after:plugin:uninstall", plugin);
				requestRender(host);
			}
		}

		return true;
	}

	/**
	 * Plugins that apply to one element: its class plugins, then its own.
	 */
	static list(
		host: Component
	): Options[] {
		return [
			...Runtime.collect(host.constructor),
			...stateOf(host).own
		];
	}

	/**
	 * Walks up the component class and collects all plugins.
	 * 
	 * @param ctor The component constructor.
	 * @returns List of attached plugins.
	 */
	static collect(
		ctor: object
	): Options[] {
		const out: Options[] = [];

		let current: any = ctor;

		while (
			current &&
			current !== Function.prototype
		) {
			const own =
				REGISTRY.get(current);

			if (own?.length) {
				out.push(...own);
			}

			current =
				Object.getPrototypeOf(
					current
				);
		}

		const seen =
			new Set<any>();

		const unique: Options[] = [];

		for (const option of out) {
			const key =
				keyOf(option.plugin);

			if (seen.has(key)) {
				continue;
			}

			seen.add(key);
			unique.push(option);
		}

		return unique;
	}

	static has(
		ctor: object,
		plugin: Ctor
	) {
		const list =
			registryOf(ctor);

		const key =
			keyOf(plugin);

		return list.some(
			option =>
				keyOf(option.plugin) === key
		);
	}

	static get<
		P extends Ctor<any, any>
	>(
		host: Component,
		plugin: P
	): Api<P> {
		const key =
			keyOf(plugin);

		const find = () =>
			stateOf(host)
				.plugins
				.find(
					current =>
						keyOf(
							current.constructor as any
						) === key
				) as
					| InstanceType<P>
					| undefined;

		// Plugins are created lazily, so an element can be configured before it
		// connects. `created()` still runs on connection.
		let instance = find();

		if (!instance) {
			instantiate(host);
			instance = find();
		}

		if (!instance) {
			throw new Error(
				`Plugin <${plugin.name}> not registered.`
			);
		}

		return instance as unknown as Api<P>;
	}
}

/**
 * Creates instances for every plugin that applies to the element and isn't
 * attached yet. Returns the new instances.
 */
function instantiate(
	host: Component
): object[] {
	const state =
		stateOf(host);

	const created: object[] = [];

	for (const option of Runtime.list(host)) {
		const key =
			keyOf(option.plugin);

		if (
			state.installed.has(key)
		) {
			continue;
		}

		state.installed.add(key);

		const instance =
			new option.plugin(
				host,
				option.options
			);

		state.plugins.push(
			instance
		);

		created.push(instance);
	}

	return created;
}

/**
 * Installs a plugin on an element that is already connected: the plugin is
 * created, receives `created()`, receives `ready()` if the element has already
 * rendered once, and the element re-renders so render hooks run.
 */
function installLate(
	host: Component,
	plugin: Ctor
) {
	runHook(
		host,
		"before:plugin:install",
		plugin
	);

	for (const instance of instantiate(host)) {
		(instance as any).created?.();

		if ((host as any).isReady) {
			(instance as any).ready?.();
		}
	}

	runHook(
		host,
		"after:plugin:install",
		plugin
	);

	requestRender(host);
}

function requestRender(
	host: Component
) {
	(host as any).requestRender?.();
}

/**
 * Plugin instances live as long as their element. They are created on the
 * first connection and receive `created()` / `removed()` on every connection
 * and disconnection, so per-element options and plugin state survive when an
 * element is removed and inserted again.
 */
hook.after(
	"create",
	(c) => {
		Runtime.track(c);

		const state =
			stateOf(c);

		state.connected = true;

		instantiate(c);

		state.plugins.forEach(
			plugin =>
				(plugin as any)
					.created?.()
		);
	},
	"plugin:install"
);

hook.before(
	"render",
	(c) => {
		stateOf(c)
			.plugins
			.forEach(
				plugin =>
					(plugin as any)
						.beforeRender?.()
			);
	},
	"plugin:before:render"
);

hook.after(
	"render",
	(c) => {
		stateOf(c)
			.plugins
			.forEach(
				plugin =>
					(plugin as any)
						.afterRender?.()
			);
	},
	"plugin:after:render"
);

hook.after(
	"ready",
	(c) => {
		stateOf(c)
			.plugins
			.forEach(
				plugin =>
					(plugin as any)
						.ready?.()
			);
	},
	"plugin:after:ready"
);

hook.before(
	"remove",
	(c) => {
		Runtime.untrack(c);

		const state =
			stateOf(c);

		state.connected = false;

		state.plugins.forEach(
			plugin =>
				(plugin as any)
					.removed?.()
		);
	},
	"plugin:before:remove"
);

hook.after(
	"adopted",
	(
		c,
		oldDoc,
		newDoc
	) => {
		stateOf(c)
			.plugins
			.forEach(
				plugin =>
					(plugin as any)
						.adopted?.(
							oldDoc,
							newDoc
						)
			);
	},
	"plugin:after:adopted"
);

/**
 * Hooked into the `before:attribute:change` hook,
 * so the plugin can deal with attribute changes.
 */
hook.before(
	"attribute:change",
	(
		c,
		name,
		oldValue,
		newValue
	) => {
		stateOf(c)
			.plugins
			.forEach(
				plugin =>
					(plugin as any)
						.attributeChanged?.(
							name,
							oldValue,
							newValue
						)
			);
	},
	"plugin:before:attribute:change"
);
