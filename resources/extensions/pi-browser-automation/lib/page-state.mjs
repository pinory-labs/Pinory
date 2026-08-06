import { evaluate } from "./cdp.mjs";

const stateExpression = String.raw`(() => {
  const selectors = [
    'a[href]', 'button', 'input', 'textarea', 'select', 'summary', 'iframe',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
    '[role="combobox"]', '[role="textbox"]', '[contenteditable="true"]', '[draggable="true"]', '[tabindex]'
  ];
  const rendered = (element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) return false;
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none' || Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') return false;
    }
    return true;
  };
  const inViewport = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom >= 0 && rect.right >= 0 && rect.top <= innerHeight && rect.left <= innerWidth;
  };
  const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const accessibleName = (element) => normalize(element.getAttribute('aria-label') || element.labels?.[0]?.innerText || element.innerText || element.getAttribute('alt') || element.getAttribute('placeholder') || element.title).slice(0, 180);
  const roleFor = (element) => element.getAttribute('role') || ({A:'link',BUTTON:'button',SELECT:'combobox',TEXTAREA:'textbox'}[element.tagName] || (element.tagName === 'INPUT' ? ({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',reset:'button'}[element.type] || 'textbox') : ''));
  const esc = (value) => CSS.escape(String(value));
  const uniqueIn = (root, selector) => {
    try { return root.querySelectorAll(selector).length === 1; } catch { return false; }
  };
  const selectorIn = (root, element) => {
    if (element.id && uniqueIn(root, '#' + esc(element.id))) return '#' + esc(element.id);
    for (const attr of ['data-testid', 'data-test', 'data-qa', 'name', 'aria-label']) {
      const value = element.getAttribute(attr);
      if (!value) continue;
      const selector = element.tagName.toLowerCase() + '[' + attr + '="' + CSS.escape(value) + '"]';
      if (uniqueIn(root, selector)) return selector;
    }
    const parts = [];
    let current = element;
    while (current && current.nodeType === 1 && parts.length < 8) {
      let part = current.tagName.toLowerCase();
      const parent = current.parentElement;
      const siblings = parent ? [...parent.children].filter((item) => item.tagName === current.tagName) : [];
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')';
      parts.unshift(part);
      const candidate = parts.join(' > ');
      if (uniqueIn(root, candidate)) return candidate;
      current = parent;
    }
    return parts.join(' > ');
  };
  const pathFor = (element) => {
    const steps = [];
    let current = element;
    while (current && current.nodeType === 1) {
      const root = current.getRootNode();
      steps.unshift({ selector: selectorIn(root, current), inShadow: root instanceof ShadowRoot });
      if (!(root instanceof ShadowRoot)) break;
      current = root.host;
    }
    return steps.length > 1 ? 'shadowpath:' + JSON.stringify(steps) : steps[0].selector;
  };
  const roots = [document];
  const seenRoots = new Set(roots);
  const elements = [];
  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index];
    for (const element of root.querySelectorAll(selectors.join(','))) {
      if (!elements.includes(element)) elements.push(element);
    }
    for (const host of root.querySelectorAll('*')) {
      if (host.shadowRoot && !seenRoots.has(host.shadowRoot)) {
        seenRoots.add(host.shadowRoot);
        roots.push(host.shadowRoot);
      }
    }
  }
  const visibleElements = elements.filter(rendered).slice(0, 300).map((element) => {
    const rect = element.getBoundingClientRect();
    const tag = element.tagName.toLowerCase();
    const type = element.getAttribute('type') || '';
    const role = roleFor(element);
    const name = accessibleName(element);
    const text = name;
    const selector = pathFor(element);
    const candidates = [];
    const root = element.getRootNode();
    const add = (candidate) => { if (!candidates.some((item) => JSON.stringify(item) === JSON.stringify(candidate))) candidates.push(candidate); };
    for (const attr of ['data-testid', 'data-test', 'data-qa', 'name', 'aria-label']) {
      const value = element.getAttribute(attr);
      if (!value) continue;
      const candidate = tag + '[' + attr + '="' + CSS.escape(value) + '"]';
      if (uniqueIn(root, candidate)) add({strategy:'selector', value: candidate});
    }
    const label = normalize(element.labels?.[0]?.innerText);
    if (label) add({strategy:'label', text: label.slice(0, 180)});
    if (role && name) add({strategy:'role', role, name});
    if (name && !['input','textarea','select'].includes(tag)) add({strategy:'text', tag, text: name});
    add({strategy:'selector', value: selector});
    return {
      tag, role, type, text, accessibleName: name,
      selector, locator: {version:1, candidates: candidates.slice(0, 12), expected:{tag, role, type, text}}, shadow: root instanceof ShadowRoot,
      disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true'), checked: typeof element.checked === 'boolean' ? element.checked : element.getAttribute('aria-checked') === 'true',
      selected: Boolean(element.selected || element.getAttribute('aria-selected') === 'true'), expanded: element.getAttribute('aria-expanded'), hidden: false, inViewport: inViewport(element),
      x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), width: Math.round(rect.width), height: Math.round(rect.height)
    };
  });
  return { url: location.href, title: document.title, readyState: document.readyState, viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY }, elements: visibleElements };
})()`;

export const resolveNodeExpression = (selector) => {
  const encoded = JSON.stringify(selector);
  return `(() => {
    const value = ${encoded};
    const normalize = (input) => String(input || '').replace(/\\s+/g, ' ').trim();
    const unique = (nodes) => [...new Set((nodes || []).filter((node) => node?.nodeType === 1))];
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') return false;
      }
      return rect.width > 0 && rect.height > 0;
    };
    const inViewport = (element) => {
      const rect = element?.getBoundingClientRect?.();
      return Boolean(rect && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth);
    };
    const nameFor = (element) => normalize(element.getAttribute('aria-label') || element.labels?.[0]?.innerText || element.innerText || element.getAttribute('alt') || element.getAttribute('placeholder') || element.title).slice(0, 180);
    const roleFor = (element) => element.getAttribute('role') || ({A:'link',BUTTON:'button',SELECT:'combobox',TEXTAREA:'textbox'}[element.tagName] || (element.tagName === 'INPUT' ? ({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',reset:'button'}[element.type] || 'textbox') : ''));
    const expectedMatch = (element, expected = {}) => (!expected.tag || element.tagName.toLowerCase() === expected.tag) && (!expected.type || element.type === expected.type) && (!expected.role || roleFor(element) === expected.role) && (!expected.text || nameFor(element) === expected.text);
    const querySimple = (candidate) => {
      if (!candidate) return [];
      if (candidate.strategy === 'selector') {
        if (typeof candidate.value !== 'string' || candidate.value.startsWith('shadowpath:')) return [];
        try { return [...document.querySelectorAll(candidate.value)]; } catch { return []; }
      }
      if (candidate.strategy === 'xpath') {
        if (typeof candidate.value !== 'string') return [];
        try {
          const result = document.evaluate(candidate.value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
          return Array.from({length: Math.min(result.snapshotLength, 500)}, (_, index) => result.snapshotItem(index)).filter(Boolean);
        } catch { return []; }
      }
      const all = [...document.querySelectorAll('a,button,input,textarea,select,summary,label,[role],[contenteditable="true"],[tabindex]')];
      if (candidate.strategy === 'role') return all.filter((element) => roleFor(element) === candidate.role && nameFor(element) === candidate.name);
      if (candidate.strategy === 'label') return [...document.querySelectorAll('label')].filter((label) => normalize(label.innerText) === candidate.text).map((label) => label.control || label.querySelector('input,textarea,select')).filter(Boolean);
      if (candidate.strategy === 'text') {
        try { return [...document.querySelectorAll(candidate.tag || 'a,button')].filter((element) => nameFor(element) === candidate.text); } catch { return []; }
      }
      return [];
    };
    const applySetOps = (nodes, operations = []) => {
      let result = unique(nodes);
      for (const operation of operations) {
        if (!result.length) return [];
        if (operation.kind === 'first') result = [result[0]];
        else if (operation.kind === 'last') result = [result[result.length - 1]];
        else if (operation.kind === 'eq') {
          const index = operation.index < 0 ? result.length + operation.index : operation.index;
          result = index >= 0 && index < result.length ? [result[index]] : [];
        }
      }
      return result;
    };
    const descendants = (nodes) => unique(nodes.flatMap((node) => [...node.querySelectorAll('*')]));
    const filterBySelector = (nodes, selector) => {
      const source = unique(nodes);
      const output = [];
      for (const group of selector?.groups || []) {
        let matched = source.filter((node) => {
          try { if (group.base !== '*' && !node.matches(group.base)) return false; } catch { return false; }
          return (group.predicates || []).every((predicate) => {
            if (predicate.kind === 'contains') return normalize(node.innerText || node.textContent).includes(normalize(predicate.value));
            if (predicate.kind === 'has') return filterBySelector(descendants([node]), predicate.selector).length > 0;
            if (predicate.kind === 'not') return filterBySelector([node], predicate.selector).length === 0;
            return false;
          });
        });
        matched = applySetOps(matched, group.setOps);
        output.push(...matched);
      }
      return unique(output);
    };
    const closestMatching = (node, selector) => {
      for (let current = node; current?.nodeType === 1; current = current.parentElement) {
        if (filterBySelector([current], selector).length) return current;
      }
      return null;
    };
    const applyAnchorOperation = (nodes, operation) => {
      const current = unique(nodes);
      if (operation.name === 'closest') return unique(current.map((node) => closestMatching(node, operation.selector)).filter(Boolean));
      if (operation.name === 'parent') return operation.selector ? filterBySelector(current.map((node) => node.parentElement), operation.selector) : unique(current.map((node) => node.parentElement));
      if (operation.name === 'parents') {
        const result = [];
        for (const node of current) for (let parent = node.parentElement; parent; parent = parent.parentElement) result.push(parent);
        return operation.selector ? filterBySelector(result, operation.selector) : unique(result);
      }
      if (operation.name === 'find') return filterBySelector(descendants(current), operation.selector);
      if (operation.name === 'children') {
        const result = current.flatMap((node) => [...node.children]);
        return operation.selector ? filterBySelector(result, operation.selector) : unique(result);
      }
      if (operation.name === 'next' || operation.name === 'prev') {
        const result = current.map((node) => operation.name === 'next' ? node.nextElementSibling : node.previousElementSibling).filter(Boolean);
        return operation.selector ? filterBySelector(result, operation.selector) : unique(result);
      }
      if (operation.name === 'siblings') {
        const result = current.flatMap((node) => [...(node.parentElement?.children || [])].filter((item) => item !== node));
        return operation.selector ? filterBySelector(result, operation.selector) : unique(result);
      }
      if (operation.name === 'filter') return filterBySelector(current, operation.selector);
      if (operation.name === 'has') return current.filter((node) => filterBySelector(descendants([node]), operation.selector).length > 0);
      if (operation.name === 'not') return current.filter((node) => filterBySelector([node], operation.selector).length === 0);
      if (operation.name === 'eq') return applySetOps(current, [{kind:'eq', index:operation.index}]);
      if (operation.name === 'first' || operation.name === 'last') return applySetOps(current, [{kind:operation.name}]);
      return [];
    };
    const matchesKind = (element, kind) => {
      if (!kind || kind === 'any') return true;
      const tag = element.tagName.toLowerCase();
      const role = roleFor(element);
      const type = element.type || '';
      if (kind === 'input') return tag === 'input';
      if (kind === 'textarea') return tag === 'textarea';
      if (kind === 'button') return tag === 'button' || role === 'button' || ['button','submit'].includes(type);
      if (kind === 'checkbox') return type === 'checkbox' || role === 'checkbox' || Boolean(element.querySelector?.('input[type="checkbox"],[role="checkbox"]'));
      if (kind === 'radio') return type === 'radio' || role === 'radio' || Boolean(element.querySelector?.('input[type="radio"],[role="radio"]'));
      if (kind === 'select') return tag === 'select' || role === 'combobox';
      if (kind === 'link') return tag === 'a' || role === 'link';
      if (kind === 'label') return tag === 'label';
      if (kind === 'clickable') return ['button','a','label','span','div'].includes(tag) || ['button','link'].includes(role);
      return false;
    };
    const resolveAnchor = (candidate) => {
      const main = candidate.main || {};
      const kindSelectors = {
        input:'input', textarea:'textarea', button:'button,input[type="button"],input[type="submit"],[role="button"]',
        checkbox:'input[type="checkbox"],[role="checkbox"]', radio:'input[type="radio"],[role="radio"],label',
        select:'select,[role="combobox"]', link:'a,[role="link"]', label:'label,span,div',
        clickable:'button,a,label,[role="button"],[role="link"],input[type="button"],input[type="submit"],input[type="radio"],input[type="checkbox"],span,div',
        any:'input,textarea,button,select,a,label,[role],span,div'
      };
      let mains = main.selector ? querySimple(main.selector) : [...document.querySelectorAll(kindSelectors[main.kind || 'any'] || kindSelectors.any)];
      mains = unique(mains).filter((element) => matchesKind(element, main.kind));
      if (main.text) mains = mains.filter((element) => [nameFor(element), element.value, element.getAttribute('placeholder'), element.getAttribute('title')].some((text) => normalize(text).includes(normalize(main.text))));
      if (main.filters?.visible !== undefined) mains = mains.filter((element) => visible(element) === main.filters.visible);
      if (main.filters?.inViewport !== undefined) mains = mains.filter((element) => inViewport(element) === main.filters.inViewport);
      if (mains.length > 250) return [];
      const matches = [];
      const traces = [];
      for (const mainElement of mains) {
        const evidence = [];
        let passed = true;
        for (const anchor of candidate.anchors || []) {
          let nodes = [mainElement];
          for (const operation of anchor.operations || []) nodes = applyAnchorOperation(nodes, operation);
          if (!nodes.length) { passed = false; break; }
          evidence.push({name:anchor.name, matchedCount:nodes.length, sampleTexts:nodes.slice(0,3).map((node) => normalize(node.innerText || node.textContent).slice(0,180))});
        }
        if (passed) { matches.push(mainElement); traces.push(evidence); }
      }
      globalThis.__piBrowserAutomationTargetReceipt = {
        kind:'anchor', mainCandidateCount:mains.length, survivingMainCount:matches.length,
        selectedTag:matches.length === 1 ? matches[0].tagName.toLowerCase() : null,
        selectedLabel:matches.length === 1 ? nameFor(matches[0]) : null,
        anchors:matches.length === 1 ? traces[0] : []
      };
      return matches;
    };
    const resolveCandidate = (candidate) => candidate?.strategy === 'anchor' ? resolveAnchor(candidate) : querySimple(candidate);
    if (value.startsWith('locatorpath:')) {
      const locator = JSON.parse(value.slice(12));
      globalThis.__piBrowserAutomationTargetReceipt = null;
      for (const candidate of locator.candidates || []) {
        if (candidate.strategy === 'selector' && typeof candidate.value === 'string' && candidate.value.startsWith('shadowpath:')) continue;
        let matches = resolveCandidate(candidate).filter((element) => visible(element) && expectedMatch(element, locator.expected));
        if (candidate.filters?.visible !== undefined) matches = matches.filter((element) => visible(element) === candidate.filters.visible);
        if (candidate.filters?.inViewport !== undefined) matches = matches.filter((element) => inViewport(element) === candidate.filters.inViewport);
        if (matches.length === 1) {
          globalThis.__piBrowserAutomationTargetReceipt ||= {kind:candidate.strategy || 'unknown', survivingMainCount:1, selectedTag:matches[0].tagName.toLowerCase(), selectedLabel:nameFor(matches[0])};
          return matches[0];
        }
      }
      return null;
    }
    let root = document;
    let element = null;
    if (value.startsWith('shadowpath:')) {
      const steps = JSON.parse(value.slice(11));
      for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index];
        element = root.querySelector(step.selector);
        if (!element) return null;
        if (steps[index + 1]?.inShadow) root = element.shadowRoot;
        if (!root) return null;
      }
    } else {
      element = document.querySelector(value);
    }
    return element;
  })()`;
};

const resolveExpression = (selector) => `(() => {
  const element = ${resolveNodeExpression(selector)};
  if (!element) return null;
  element.scrollIntoView({block: 'center', inline: 'center', behavior: 'instant'});
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight, disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true') };
})()`;

export async function capturePageState(connection, maxElements = 120) {
  const state = await evaluate(connection, stateExpression);
  state.elements = state.elements.slice(0, Math.max(1, Math.min(300, Number(maxElements) || 120)));
  const refs = new Map();
  const lines = [`url=${state.url}`, `title=${state.title}`, `ready=${state.readyState}`];
  state.elements.forEach((element, index) => {
    const ref = index + 1;
    refs.set(ref, element);
    const flags = [element.disabled ? "disabled" : "", element.checked ? "checked" : "", element.selected ? "selected" : "", element.expanded === "true" ? "expanded" : element.expanded === "false" ? "collapsed" : "", element.inViewport ? "" : "offscreen", element.shadow ? "shadow" : ""].filter(Boolean).join(",");
    const kind = [element.tag, element.role, element.type].filter(Boolean).join("/");
    lines.push(`[${ref}] ${kind}${flags ? ` (${flags})` : ""}${element.text ? ` ${element.text}` : ""}`);
  });
  return { state, refs, text: lines.join("\n") };
}

export async function resolveElement(connection, element) {
  if (typeof connection.resolveElementBox === "function") {
    const result = await connection.resolveElementBox(resolveNodeExpression(element.selector));
    if (!result) throw new Error("Element is no longer available; call browser_state again");
    if (result.disabled) throw new Error("Element is disabled");
    return result;
  }
  const result = await evaluate(connection, resolveExpression(element.selector));
  if (!result) throw new Error("Element is no longer available; call browser_state again");
  if (result.disabled) throw new Error("Element is disabled");
  return result;
}
