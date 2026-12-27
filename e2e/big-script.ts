interface Wire {
  id: string;
  from: { node: string; pin: string };
  to: { node: string; pin: string };
}

/** One trigger, 99 delays in a chain, and 100 math blocks that feed them. */
export function bigScript(): { nodes: unknown[]; edges: Wire[] } {
  const nodes: unknown[] = [];
  const edges: Wire[] = [];
  const at = (i: number): { x: number; y: number } => ({
    x: (i % 20) * 260,
    y: Math.floor(i / 20) * 220,
  });
  const wire = (from: string, to: string): void => {
    const [a = "", aPin = ""] = from.split(".");
    const [b = "", bPin = ""] = to.split(".");
    edges.push({
      id: `e${String(edges.length)}`,
      from: { node: a, pin: aPin },
      to: { node: b, pin: bPin },
    });
  };
  const literals = { a: 1, b: 1 };
  nodes.push({ id: "d0", type: "trigger.onRun", position: at(0) });
  for (let i = 0; i < 100; i += 1) {
    nodes.push({ id: `m${String(i)}`, type: "data.math", position: at(100 + i), literals });
    if (i > 0) {
      nodes.push({ id: `d${String(i)}`, type: "flow.delay", position: at(i) });
      wire(`d${String(i - 1)}.exec`, `d${String(i)}.exec`);
      wire(`m${String(i)}.result`, `d${String(i)}.seconds`);
      wire(`m${String(i - 1)}.result`, `m${String(i)}.a`);
    }
  }
  for (const i of [1, 2, 3]) {
    wire(`m0.result`, `m${String(i)}.b`);
  }
  return { nodes, edges };
}
