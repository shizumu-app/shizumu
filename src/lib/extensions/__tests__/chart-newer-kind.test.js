// A chart whose kind this build does not know: a newer build drew it. The
// desktop builder has no form for it, and a save from the builder would
// rewrite it as a flowchart; the placeholder used to put the raw kind
// straight into innerHTML. Real NodeView, real builder.
import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Chart, chartBuilderOpens, NEWER_CHART_LABEL, CHART_KINDS } from "../chart.js";
import { renderMermaidInto } from "../chart-render.js";
import { render, cleanupAll } from "../../ui/test-helper.js";
import ChartBuilder from "../../../components/ChartBuilder.svelte";

let editor = null;
afterEach(() => { editor?.destroy(); editor = null; cleanupAll(); });

function makeEditor(kind, onOpen) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  editor = new Editor({
    element: host,
    extensions: [StarterKit.configure({ codeBlock: false }), Chart.configure({ onOpen })],
    content: { type: "doc", content: [{ type: "chart", attrs: { kind, source: { nodes: [] } } }] },
  });
  return editor;
}

describe("chartBuilderOpens", () => {
  it("opens on a create, a kind this build knows, and a chart with no stored kind", () => {
    expect(chartBuilderOpens({ mode: "create" })).toBe(true);
    for (const kind of CHART_KINDS) expect(chartBuilderOpens({ mode: "edit", attrs: { kind } })).toBe(true);
    expect(chartBuilderOpens({ mode: "edit", attrs: {} })).toBe(true);
  });
  it("does not open on a kind a newer build made", () => {
    expect(chartBuilderOpens({ mode: "edit", attrs: { kind: "sankey" } })).toBe(false);
  });
});

describe("the chart NodeView on a kind it does not know", () => {
  it("says made in a newer version, and a click does not open the builder", async () => {
    const onOpen = vi.fn();
    const ed = makeEditor("sankey", onOpen);
    const wrap = ed.view.dom.querySelector(".chart-block");
    await new Promise((r) => setTimeout(r, 0));
    expect(wrap.querySelector(".chart-placeholder-label").textContent).toBe(NEWER_CHART_LABEL);
    wrap.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(wrap.classList.contains("chart-editable")).toBe(false);
  });

  it("never puts the stored kind into the page as markup", () => {
    const ed = makeEditor('<img src="x" onerror="window.__chartXss=1">', () => {});
    expect(ed.view.dom.querySelector(".chart-block img")).toBe(null);
  });

  it("the control: a kind it knows still opens the builder on a click", () => {
    const onOpen = vi.fn();
    const ed = makeEditor("flowchart", onOpen);
    ed.view.dom.querySelector(".chart-block").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ mode: "edit", attrs: expect.objectContaining({ kind: "flowchart" }) }));
  });
});

it("renderMermaidInto says made in a newer version for an unknown kind", async () => {
  const el = document.createElement("div");
  expect(await renderMermaidInto(el, { kind: "sankey", source: {} })).toEqual({ ok: false });
  expect(el.querySelector(".chart-placeholder-label").textContent).toBe(NEWER_CHART_LABEL);
});

it("the static render labels an unknown kind as a newer version's", () => {
  const ed = makeEditor("flowchart", () => {});
  const spec = ed.schema.nodes.chart.spec.toDOM(ed.schema.nodes.chart.create({ kind: "sankey" }));
  expect(JSON.stringify(spec)).toContain(NEWER_CHART_LABEL);
});

describe("ChartBuilder on a kind it does not know", () => {
  it("does not open, and hands the request back", async () => {
    const onCancel = vi.fn();
    const { target } = render(ChartBuilder, { builderState: { mode: "edit", pos: 0, attrs: { kind: "sankey", source: { flows: [1] } } }, onSave: vi.fn(), onCancel });
    await tick();
    expect(document.querySelector(".builder")).toBe(null);
    expect(onCancel).toHaveBeenCalled();
    target.remove();
  });
});
