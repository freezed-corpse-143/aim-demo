import { describe, expect, it, vi } from "vitest";
import type { VNode } from "../../src/model/types";
import { h, render } from "../../src/ui/dom";

const looseH = h as unknown as (
  tag: string,
  props?: VNode["props"],
  ...children: unknown[]
) => VNode;

const textOf = (node: VNode | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");

describe("render", () => {
  it("renders an SVG chart in the SVG namespace inside an HTML screen", () => {
    const made: Array<{ tag: string; ns: string | null }> = [];
    const element = (tag: string, ns: string | null) => ({
      tag, ns,
      setAttribute: () => {},
      append: () => {},
    });
    vi.stubGlobal("document", {
      createElement(tag: string) {
        made.push({ tag, ns: null });
        return element(tag, null);
      },
      createElementNS(ns: string, tag: string) {
        made.push({ tag, ns });
        return element(tag, ns);
      },
      createTextNode: (text: string) => text,
    });
    try {
      render(h("section", undefined,
        h("svg", undefined, h("polyline", { points: "0,0 1,1" }))));
      expect(made).toEqual([
        { tag: "section", ns: null },
        { tag: "svg", ns: "http://www.w3.org/2000/svg" },
        { tag: "polyline", ns: "http://www.w3.org/2000/svg" },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("h", () => {
  it("omits undefined props", () => {
    const node = h("div", undefined, "content");
    expect(Object.prototype.hasOwnProperty.call(node, "props")).toBe(false);
    expect(node.props).toBeUndefined();
  });

  it("keeps props by reference", () => {
    const props = { class: "card", "data-id": 7, hidden: true };
    const node = h("div", props, "content");
    expect(node.props).toBe(props);
    expect(node.tag).toBe("div");
  });

  it("flattens nested children and drops nullish values", () => {
    const bold = h("b", undefined, "B");
    const node = looseH("div", { class: "root" }, "A", [bold, null, undefined, ["C", null]], "D");

    expect(node.children).toHaveLength(4);
    expect(node.children?.[0]).toBe("A");
    expect(node.children?.[1]).toBe(bold);
    expect(node.children?.[2]).toBe("C");
    expect(node.children?.[3]).toBe("D");
    expect(textOf(node)).toBe("ABCD");
  });

  it("omits children when everything is nullish", () => {
    const node = looseH("div", undefined, null, undefined, []);
    expect(Object.prototype.hasOwnProperty.call(node, "children")).toBe(false);
  });
});
