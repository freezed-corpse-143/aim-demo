import { describe, expect, it } from "vitest";
import type { VNode } from "../../src/model/types";
import { h } from "../../src/ui/dom";

const looseH = h as unknown as (
  tag: string,
  props?: VNode["props"],
  ...children: unknown[]
) => VNode;

const textOf = (node: VNode | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");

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
