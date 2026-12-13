import { describe, it, expect, afterEach } from "vitest";
import { detectLogseqRuntime } from "./logseq-runtime";

function setWindowLogseq(logseq: unknown): void {
  (window as any).logseq = logseq;
}

function logseqWithGraph(
  graph: unknown,
  db: Partial<{ datascriptQuery: boolean; transact: boolean }> = {},
) {
  return {
    App: { getCurrentGraph: () => graph },
    DB: {
      datascriptQuery: db.datascriptQuery ? () => [] : undefined,
      transact: db.transact ? () => undefined : undefined,
    },
  };
}

afterEach(() => {
  delete (window as any).logseq;
});

describe("detectLogseqRuntime", () => {
  it("reports legacy mode with all-negative capabilities when no api is present", async () => {
    setWindowLogseq(undefined);
    const runtime = await detectLogseqRuntime();
    expect(runtime.mode).toBe("legacy");
    expect(runtime.capabilities).toEqual({
      db: false,
      datascriptQuery: false,
      transact: false,
      graphPathLooksDb: false,
      graphNameLooksDb: false,
    });
    expect(runtime.reasons).toContain("selected mode=legacy from 0 positive DB signals");
  });

  it("detects a db graph by path alone but keeps legacy below two signals", async () => {
    setWindowLogseq(logseqWithGraph({ path: "/home/me/.logseq/graphs/mygraph" }));
    const runtime = await detectLogseqRuntime();
    expect(runtime.mode).toBe("legacy");
    expect(runtime.capabilities.graphPathLooksDb).toBe(true);
    expect(runtime.capabilities.graphNameLooksDb).toBe(false);
    expect(runtime.reasons).toContain(
      "graph path matched DB heuristic: /home/me/.logseq/graphs/mygraph",
    );
  });

  it("falls back to the graph url when path is empty", async () => {
    setWindowLogseq(logseqWithGraph({ path: "", url: "file:///graphs/demo" }));
    const runtime = await detectLogseqRuntime();
    expect(runtime.capabilities.graphPathLooksDb).toBe(true);
    expect(runtime.capabilities.graphNameLooksDb).toBe(false);
    expect(runtime.mode).toBe("legacy");
    expect(runtime.reasons).toContain("graph path matched DB heuristic: file:///graphs/demo");
  });

  it("selects db mode when path and name signals combine", async () => {
    setWindowLogseq(logseqWithGraph({ path: "/graphs/work", name: "my-db-graph" }));
    const runtime = await detectLogseqRuntime();
    expect(runtime.mode).toBe("db");
    expect(runtime.reasons).toContain("selected mode=db from 2 positive DB signals");
    expect(runtime.reasons).toContain("graph name matched DB heuristic: my-db-graph");
  });

  it("detects db mode from the demo name plus datascript capabilities", async () => {
    setWindowLogseq(logseqWithGraph({ name: "demo" }, { datascriptQuery: true, transact: true }));
    const runtime = await detectLogseqRuntime();
    expect(runtime.mode).toBe("db");
    expect(runtime.capabilities.db).toBe(true);
    expect(runtime.capabilities.datascriptQuery).toBe(true);
    expect(runtime.capabilities.transact).toBe(true);
    expect(runtime.capabilities.graphNameLooksDb).toBe(true);
    expect(runtime.capabilities.graphPathLooksDb).toBe(false);
  });

  it("survives getCurrentGraph throwing and keeps legacy mode", async () => {
    setWindowLogseq({
      App: {
        getCurrentGraph: () => {
          throw new Error("boom");
        },
      },
    });
    const runtime = await detectLogseqRuntime();
    expect(runtime.mode).toBe("legacy");
    expect(runtime.capabilities.graphPathLooksDb).toBe(false);
    expect(runtime.capabilities.graphNameLooksDb).toBe(false);
  });
});
