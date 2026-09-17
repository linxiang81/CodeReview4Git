import { describe, it, expect } from "vitest"
import { pathToRepoDir, slugify } from "./slug"

describe("pathToRepoDir", () => {
  it("maps Windows drive paths to OCR sessions dir names", () => {
    expect(pathToRepoDir("C:\\Temp\\example\\clone-test")).toBe("C_Temp-example-clone-test")
    expect(
      pathToRepoDir("E:\\workspace\\project\\data\\repos\\codereview4git"),
    ).toBe("E_workspace-project-data-repos-codereview4git")
    expect(
      pathToRepoDir("E:\\workspace\\project\\data\\repos\\e2e-demo-4"),
    ).toBe("E_workspace-project-data-repos-e2e-demo-4")
  })

  it("handles trailing separators and nested names", () => {
    expect(pathToRepoDir("E:\\workspace\\demo")).toBe("E_workspace-demo")
  })
})

describe("slugify", () => {
  it("normalizes names", () => {
    expect(slugify("My Project!")).toBe("my-project")
    expect(slugify("codereview4git")).toBe("codereview4git")
    expect(slugify("!!!")).toBe("project")
  })
})
