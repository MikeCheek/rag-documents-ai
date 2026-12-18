import { NextResponse } from "next/server";

/**
 * The request's JSON body, or a 400 response when it's missing or isn't
 * valid JSON. Without this, `await req.json()` throws a SyntaxError that
 * each route's catch turned into a 500 with the parser's message.
 *
 *   const body = await readJson(req);
 *   if (body instanceof Response) return body;
 *
 * Parsed JSON is never a Response, so the check is unambiguous.
 */
export async function readJson(req: Request): Promise<any> {
  let text: string;
  try {
    text = await req.text();
  } catch {
    return NextResponse.json({ error: "Couldn't read the request body." }, { status: 400 });
  }
  if (!text.trim()) return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  try {
    return JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "The request body isn't valid JSON." }, { status: 400 });
  }
}
