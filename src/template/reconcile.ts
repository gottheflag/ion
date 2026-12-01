export function reconcile(
	currentParent: Node & ParentNode,
	nextParent: Node & ParentNode
): void {
	let current = currentParent.firstChild;
	let next = nextParent.firstChild;

	while (current || next) {
		if (!current) {
			while (next) {
				const nextSibling: ChildNode | null = next.nextSibling;

				currentParent.appendChild(next);
				next = nextSibling;
			}

			return;
		}

		if (!next) {
			while (current) {
				const nextSibling: ChildNode | null = current.nextSibling;

				current.remove();
				current = nextSibling;
			}

			return;
		}

		if (canPatch(current, next)) {
			patch(current, next);

			current = current.nextSibling;
			next = next.nextSibling;

			continue;
		}

		const currentSibling: ChildNode | null =
			current.nextSibling;

		const nextSibling: ChildNode | null =
			next.nextSibling;

		currentParent.replaceChild(next, current);

		current = currentSibling;
		next = nextSibling;
	}
}

function canPatch(current: Node, next: Node): boolean {
	if (current.nodeType !== next.nodeType) {
		return false;
	}

	if (current.nodeType !== Node.ELEMENT_NODE) {
		return true;
	}

	const currentElement = current as Element;
	const nextElement = next as Element;

	return (
		currentElement.namespaceURI === nextElement.namespaceURI &&
		currentElement.localName === nextElement.localName &&
		currentElement.getAttribute("is") === nextElement.getAttribute("is")
	);
}

function patch(current: Node, next: Node): void {
	if (
		current.nodeType === Node.TEXT_NODE ||
		current.nodeType === Node.COMMENT_NODE
	) {
		if (current.nodeValue !== next.nodeValue) {
			current.nodeValue = next.nodeValue;
		}

		return;
	}

	if (current.nodeType !== Node.ELEMENT_NODE) {
		return;
	}

	const currentElement = current as Element;
	const nextElement = next as Element;

	patchAttributes(currentElement, nextElement);

	if (isHtml(currentElement, "textarea")) {
		// A textarea's text is only its default value; once edited, the shown
		// value lives in `.value`. Push template changes through to it.
		const previous = currentElement.textContent;
		const text = nextElement.textContent;

		reconcile(currentElement, nextElement);

		if (previous !== text) {
			(currentElement as HTMLTextAreaElement).value = text ?? "";
		}

		return;
	}

	reconcile(currentElement, nextElement);
}

function isHtml(element: Element, localName: string): boolean {
	return (
		element.localName === localName &&
		element.namespaceURI === "http://www.w3.org/1999/xhtml"
	);
}

/**
 * Attributes that only set a form control's default state. After the user
 * interacts with the control, the browser shows the matching property
 * instead, so a changed attribute must also be written to the property.
 */
function syncProperty(element: Element, name: string, next: Element): void {
	if (isHtml(element, "input")) {
		const input = element as HTMLInputElement;

		if (name === "value") {
			// A file input's value can only be cleared from script.
			if (input.type === "file") {
				if (!next.hasAttribute("value")) input.value = "";
				return;
			}

			input.value = next.getAttribute("value") ?? "";
		} else if (name === "checked") {
			input.checked = next.hasAttribute("checked");
		}

		return;
	}

	if (isHtml(element, "option") && name === "selected") {
		(element as HTMLOptionElement).selected = next.hasAttribute("selected");
	}
}

function patchAttributes(
	current: Element,
	next: Element
): void {
	const currentAttributes = current.attributes;
	const nextAttributes = next.attributes;

	// Remove attributes that are gone. Walk backwards: removal shifts indexes.
	for (let i = currentAttributes.length - 1; i >= 0; i--) {
		const attribute = currentAttributes[ i ];

		if (
			!next.hasAttributeNS(
				attribute.namespaceURI,
				attribute.localName
			)
		) {
			const { namespaceURI, localName } = attribute;

			current.removeAttributeNS(
				namespaceURI,
				localName
			);

			if (!namespaceURI) {
				syncProperty(current, localName, next);
			}
		}
	}

	for (let i = 0; i < nextAttributes.length; i++) {
		const attribute = nextAttributes[ i ];

		const currentValue = current.getAttributeNS(
			attribute.namespaceURI,
			attribute.localName
		);

		if (currentValue === attribute.value) {
			continue;
		}

		if (attribute.namespaceURI) {
			current.setAttributeNS(
				attribute.namespaceURI,
				attribute.name,
				attribute.value
			);
		} else {
			current.setAttribute(
				attribute.name,
				attribute.value
			);

			syncProperty(current, attribute.localName, next);
		}
	}
}
