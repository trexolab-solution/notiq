// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  SNIPPETS_EVENT, filterSnippets, parseSnippets, readGlobalSnippets, serializeSnippets, snippetInput, snippetLabel, writeGlobalSnippets,
} from "./snippets";

describe("snippets", () => {
  beforeEach(() => localStorage.clear());

  it("keeps only well-formed rows and drops empty commands when saved", () => {
    expect(parseSnippets(null)).toEqual([]);
    expect(parseSnippets("not json")).toEqual([]);
    expect(parseSnippets('{"a":1}')).toEqual([]);
    const list = parseSnippets(JSON.stringify([
      { id: "a", name: "Logs", command: "tail -f x.log" }, { id: "b", command: "  " }, null, { name: "no command" }, { command: "uptime" },
    ]));
    expect(list.map((s) => s.command)).toEqual(["tail -f x.log", "uptime"]);
    expect(list[1].id).toBeTruthy();                                   // an id is given when missing
    const out = JSON.parse(serializeSnippets([...list, { id: "c", name: " x ", command: "" }]));
    expect(out).toHaveLength(2);
  });

  it("labels, filters and types commands", () => {
    const s = { id: "1", name: "", command: "sudo systemctl restart nginx\necho done" };
    expect(snippetLabel(s)).toBe("sudo systemctl restart nginx");
    expect(snippetLabel({ ...s, name: "Restart" })).toBe("Restart");
    expect(filterSnippets([s, { id: "2", name: "Disk", command: "df -h" }], "NGINX restart").map((x) => x.id)).toEqual(["1"]);
    expect(snippetInput("a\r\nb\n\n", true)).toBe("a\rb\r");
    expect(snippetInput("a\r\nb\n\n", false)).toBe("a\nb");
  });

  it("stores the snippets for every server on this device and tells listeners", () => {
    let told = 0;
    window.addEventListener(SNIPPETS_EVENT, () => { told++; });
    writeGlobalSnippets([{ id: "1", name: "Up", command: "uptime" }]);
    expect(readGlobalSnippets()).toEqual([{ id: "1", name: "Up", command: "uptime" }]);
    expect(told).toBe(1);
  });
});
