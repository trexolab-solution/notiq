import { describe, expect, it } from "vitest";
import { ancestors, childNames } from "./RemoteTree";

describe("the folder tree's paths", () => {
  it("lists the folders from the root down to a path", () => {
    expect(ancestors("/")).toEqual(["/"]);
    expect(ancestors("/home/alice/projects")).toEqual(["/", "/home", "/home/alice", "/home/alice/projects"]);
  });

  it("lists loaded sub-folders sorted, plus the next folder on the way to the open one", () => {
    expect(childNames("/home", ["bob", "alice2", "alice10"], "/home/alice/x")).toEqual(["alice", "alice2", "alice10", "bob"]);
    expect(childNames("/", undefined, "/home/alice")).toEqual(["home"]); // a root that failed to load still shows the way
    expect(childNames("/home/alice", ["a"], "/home/alice")).toEqual(["a"]); // nothing more once at the open folder
  });
});
