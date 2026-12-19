import { describe, expect, it } from "vitest";
import {
  Stage2ClustersOutputSchema,
  Stage2ClustersOutputSchemaRepoless,
} from "../prompts";

const cluster = {
  id: "CL-01",
  slug: "country-filter",
  title: "Country filter",
  summary: "Customers want a country breakdown.",
  signalIds: ["S-01"],
  mappedModules: [] as string[],
  dominantCapabilityRelation: "missing_capability",
  contradiction: null,
};

describe("repo-less clustering schema", () => {
  it("accepts issues with no mapped files only when there is no repo", () => {
    const output = { clusters: [cluster] };
    expect(Stage2ClustersOutputSchema.safeParse(output).success).toBe(false);
    expect(Stage2ClustersOutputSchemaRepoless.safeParse(output).success).toBe(true);
  });

  it("still validates the rest of the cluster", () => {
    const output = { clusters: [{ ...cluster, signalIds: [] }] };
    expect(Stage2ClustersOutputSchemaRepoless.safeParse(output).success).toBe(false);
  });
});
