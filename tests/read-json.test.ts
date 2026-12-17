import { describe, expect, it } from "vitest";
import { readJson } from "@/lib/http/read-json";

const post = (body?: string) => new Request("http://localhost/api/x", { method: "POST", body });

describe("readJson", () => {
  it("returns the parsed body", async () => {
    expect(await readJson(post('{"content":"hi"}'))).toEqual({ content: "hi" });
  });

  it.each([
    ["invalid JSON", "{oops", "The request body isn't valid JSON."],
    ["an empty body", "", "Expected a JSON body."],
    ["no body", undefined, "Expected a JSON body."],
  ])("answers %s with a 400, not a 500", async (_, body, error) => {
    const result = await readJson(post(body));
    expect(result).toBeInstanceOf(Response);
    expect(result.status).toBe(400);
    expect(await result.json()).toEqual({ error });
  });
});
