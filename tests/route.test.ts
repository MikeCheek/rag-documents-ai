import { describe, expect, it } from "vitest";
import { chooseRoute, fallbackLookupInput, routingText, type RouteInput } from "@/lib/agent/route";

const defaults: Omit<RouteInput, "query"> = {
  previousQuestion: null, topSimilarity: null, hasDocuments: true, scoped: false, webAvailable: true,
};
const route = (query: string, patch: Partial<RouteInput> = {}) => chooseRoute({ ...defaults, query, ...patch }).route;

describe("agent source routing", () => {
  it.each([
    ["Translate this text", "none"],
    ["Scrivi una poesia", "none"],
    ["Read my survey and find newer methods", "both"],
    ["Ci sono metodi più recenti di quelli nei miei documenti?", "both"],
    ["Search the web for Rust tutorials", "web"],
    ["Cerca sul web i riferimenti", "web"],
    ["What's the price today?", "web"],
    ["Quanto costa oggi?", "web"],
    ["What does my paper conclude?", "docs"],
    ["Does my Harbor field manual specify a badge replacement fee?", "docs"],
    ["Compare my field manual with the latest findings on the web", "both"],
    ["Find the latest recalls for my manual gearbox", "web"],
    ["Cosa conclude questo articolo?", "docs"],
    ["Explain monads", "unsure"],
    ["Spiega le monadi", "unsure"],
    ["Use the calculator on the expression `2 +* 3` exactly as written, and tell me what happened.", "none"],
    ["Run Python to plot a sine wave", "none"],
    ["Usa la calcolatrice per 17% di 2340", "none"],
  ] as const)("routes %s to %s", (query, expected) => expect(route(query)).toBe(expected));

  it("starts with a built-in tool the request names, even with a close passage", () => {
    expect(route("Use the calculator on `2 +* 3`", { topSimilarity: 0.95 })).toBe("none");
    expect(route("Use the calculator on the totals in my invoice", { topSimilarity: 0.95 })).toBe("docs");
  });

  it("uses the calibrated similarity, with a higher bar for pairing current facts with documents", () => {
    expect(route("Explain monads", { topSimilarity: 0.878 })).toBe("unsure");
    expect(route("Explain monads", { topSimilarity: 0.879 })).toBe("docs");
    expect(route("Recent research", { topSimilarity: 0.908 })).toBe("web");
    expect(route("Recent research", { topSimilarity: 0.91 })).toBe("both");
    expect(route("Explain monads", { topSimilarity: 0.99, embeddingModel: "unmeasured" })).toBe("unsure");
    expect(route("Explain monads", { topSimilarity: 0.99, passageContext: "title" })).toBe("unsure");
  });

  it("uses recent document context only with topical or similarity support", () => {
    const previousQuestion = "How do straight paths improve diffusion models?";
    const recentQuestions = [{ query: previousQuestion, scoped: true }];
    expect(route("Where are straight paths useful?", { previousQuestion, recentQuestions })).toBe("docs");
    expect(route("How do I cook pasta?", { previousQuestion, recentQuestions, topSimilarity: 0.8 })).toBe("unsure");
    expect(route("How do I compare energy use?", {
      previousQuestion: "How do I measure efficiency?",
      recentQuestions: [{ query: "How do I measure efficiency?" }, { query: "Find energy benchmarks in my documents." }],
      topSimilarity: 0.87,
    })).toBe("docs");
  });

  it("keeps image questions, prompt-writing and tool notices from inheriting web searches", () => {
    const previousQuestion = "Find the latest cameras online.";
    expect(route("And which one?", { previousQuestion, hasAttachment: true, topSimilarity: 0.99 })).toBe("unsure");
    expect(route("Search the web for camera reviews", { hasAttachment: true })).toBe("web");
    expect(route("You have a weather API available as a tool", { previousQuestion })).toBe("none");
    expect(route("Give me a prompt that will call a tool", { previousQuestion, topSimilarity: 0.99 })).toBe("none");
    expect(route("Which computer vision projects are mentioned?", {
      previousQuestion: "Is there any news about computer vision in Sicily?",
    })).toBe("web");
  });

  it("recognizes direct explanations and gives explicit source intent priority", () => {
    expect(route("How do I build a diffusion model step by step?", { topSimilarity: 0.875 })).toBe("none");
    expect(route("Can you provide examples of successful governance frameworks?")).toBe("none");
    expect(route("Can you provide examples of frameworks from my documents?")).toBe("docs");
    expect(route("Can you provide examples of recent governance frameworks?")).toBe("web");
  });

  it("avoids a Shelf lookup for standalone instructions or a named tool's capabilities", () => {
    const previousQuestion = "Which documents do you have?";
    expect(route("How can I teach a robot to navigate an office?", { previousQuestion, topSimilarity: 0.9 })).toBe("none");
    expect(route("How can I teach a robot to navigate an office using my notes?", { topSimilarity: 0.9 })).toBe("docs");
    expect(route("Is the GitLab MCP capable of reading issues?", {
      previousQuestion, recentQuestions: [{ query: previousQuestion, scoped: true }], topSimilarity: 0.9,
    })).toBe("none");
  });

  it("honors scope and available sources, and keeps pattern routing when retrieval fails", () => {
    expect(route("Explain monads", { scoped: true })).toBe("docs");
    expect(route("Search the web", { scoped: true })).toBe("both");
    expect(route("Grazie!", { scoped: true, topSimilarity: 0.9 })).toBe("none");
    expect(route("My paper", { hasDocuments: false })).toBe("unsure");
    expect(route("Recent findings on my paper", { hasDocuments: false })).toBe("web");
    expect(route("Search the web", { webAvailable: false })).toBe("unsure");
    expect(route("Recent findings on my paper", { webAvailable: false })).toBe("docs");
    expect(route("My paper", { topSimilarity: null })).toBe("docs");
  });

  it("inherits a prior question only for continuations", () => {
    const previousQuestion = "What's the current LTS version of Node.js?";
    expect(route("And for Python?", { previousQuestion })).toBe("web");
    expect(route("E per Python?", { previousQuestion })).toBe("web");
    expect(routingText("Translate that into Italian", previousQuestion)).toBe("Translate that into Italian");
    expect(route("Translate that into Italian", { previousQuestion })).toBe("none");
    expect(routingText("Capital of France?", previousQuestion)).toBe("Capital of France?");
    expect(routingText("What is the capital of France?", previousQuestion)).toBe("What is the capital of France?");
  });

  it("keeps an evidence-backed document follow-up on the Shelf", () => {
    const previousQuestion = "Which baseline did the Sparrow tracking experiment use?";
    const previousDocumentEvidence = true;
    expect(route("What was its main result?", { previousQuestion, previousDocumentEvidence, topSimilarity: 0.81 })).toBe("docs");
    expect(routingText("What was its main result?", previousQuestion)).toContain(previousQuestion);
    expect(route("What was its main result?", { previousQuestion, topSimilarity: 0.81 })).toBe("unsure");
    expect(route("Explain monads", { previousQuestion, previousDocumentEvidence })).toBe("unsure");
  });

  it("lets explicit web-only clarifications change source and recognizes current compatibility and versions", () => {
    const previousQuestion = "Look for this paper on Skylark migration.";
    expect(route("Look online for it", { previousQuestion, previousDocumentEvidence: true })).toBe("web");
    expect(route("Compare this paper with the latest findings on the web", { previousQuestion })).toBe("both");
    expect(route("Check whether Orbit Desk still supports the standard camera driver.")).toBe("web");
    expect(route("What is the current Node.js LTS version?")).toBe("web");
  });

  it("covers the documented false positives and leaves ambiguous recency to the agent", () => {
    expect(route("Rewrite this sentence more politely: send me the file now", { topSimilarity: 0.9 })).toBe("none");
    expect(route("Translate this into Italian: I went online today")).toBe("none");
    expect(route("Find the official documentation page for PostgreSQL logical replication", { topSimilarity: 0.861 })).toBe("web");
    expect(route("Has anyone beaten the scores in my benchmark paper?")).toBe("docs");
    expect(route("retry", { previousQuestion: "search the web for the latest computer vision research papers" })).toBe("web");
  });

  it("only falls back to a public-style standalone query or an explicit URL", () => {
    expect(fallbackLookupInput("web_search", "Recent Rust changes", "Recent Rust changes")).toEqual({ query: "Recent Rust changes" });
    expect(fallbackLookupInput("web_search", "And today?", "A previous question\nAnd today?")).toBeNull();
    expect(fallbackLookupInput("web_search", "Is my private report current?", "Is my private report current?")).toBeNull();
    expect(fallbackLookupInput("fetch_web_page", "Read https://example.com/", "")).toEqual({ url: "https://example.com/" });
  });
});
