import type { VNode } from "../model/types";

/**
 * 模板最小实现：props 为 undefined 时不写字段；children 深度展平并丢弃 null/undefined。
 * 运行时只依赖共享 VNode 契约，不依赖 DOM。
 */
export function h(
  tag: string,
  props?: VNode["props"],
  ...children: Array<VNode | string>
): VNode {
  const flat: Array<VNode | string> = [];
  const push = (value: unknown): void => {
    if (value == null) return;
    if (Array.isArray(value)) {
      for (const child of value) push(child);
      return;
    }
    flat.push(value as VNode | string);
  };
  for (const child of children) push(child);

  const node: VNode = { tag };
  if (props != null) node.props = props;
  if (flat.length > 0) node.children = flat;
  return node;
}

/** 把 VNode 渲染成 DOM；SVG 后代须沿用其命名空间。 */
export function render(node: VNode, namespace?: string): Element {
  const ns = node.tag === "svg" ? "http://www.w3.org/2000/svg" : namespace;
  const el = ns ? document.createElementNS(ns, node.tag) : document.createElement(node.tag);
  if (node.props) {
    for (const [key, value] of Object.entries(node.props)) {
      if (value === false) continue;
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  if (node.children) {
    for (const child of node.children) {
      el.append(typeof child === "string" ? document.createTextNode(child) : render(child, ns));
    }
  }
  return el;
}
