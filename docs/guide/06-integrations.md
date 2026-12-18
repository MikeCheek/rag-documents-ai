# Integrations

Under **Method → Integrations** you can give Agent mode tools of your own:
HTTP APIs and MCP servers. Each becomes a tool the model can call, next to
the built-in ones (see [Agent mode and deep modes](03-agent-and-deep-modes.md)).

## Automation endpoints

In **Integrations → Automation endpoints**, enter an endpoint name and
select the method and path for each action it may call. Save the bearer
token shown at creation. Use **Revoke** to remove access. This section
requires `APP_PASSWORD` and an administrator sign-in.

A script can send `Authorization: Bearer <token>` to
`GET /api/endpoints/<name>` to discover its grants. For example, a grant
for `POST /chat` accepts a regular chat request at
`POST /api/endpoints/<name>/chat` and returns the usual NDJSON stream.
`GET /chats/{id}` allows the script to fetch the saved answer and routing
metadata. Uploads keep their multipart format and downloads keep their
original response bodies. Endpoint management uses a browser session.
For rollout monitoring, `GET /agent-routing` reports the number of Agent
turns by policy. Add `?ids=12,34` for the first source, sources used across
the turn, and response time for those saved answers.
The [routing evaluator](../design/agent-router.md#when-to-call-it-done)
can read these fields over HTTP and serve as a scripted acceptance check.
A request whose body is missing or isn't valid JSON gets a 400 with a
short error, never a 500.

**Full access (development only).** Ticking **Full access** instead of
choosing operations creates an endpoint that may call every operation,
including ones added in later versions and the danger zone. The list shows
it with a red "Full access · development only" badge, and
`GET /api/endpoints/<name>` answers `"fullAccess": true` with every
operation. Anyone with its token can read and change all chats and
documents, change settings, and erase everything, so use it only for
local development on an app that others can't reach (Docker publishes it
on `127.0.0.1` only), and revoke it when you're done.

Use HTTPS outside localhost and keep bearer tokens out of URLs and logs.
[OWASP REST security guidance](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)

## API connections

A **connection** is a base URL plus how to authenticate, shared by any
number of tools:

- **Auth**: none, a Bearer token, a custom header (name and value), or a
  key in the query string.
- **Secrets stay on the server.** They are never sent to the browser after
  saving (the form shows "unchanged") and never shown to the model.
- **Private network access** is off by default: tool calls can't reach
  localhost, your LAN or cloud metadata addresses (see Security below).
  Turn it on for a connection only when that API really runs on your
  network.

## Importing an OpenAPI spec

Paste an OpenAPI 3.x or Swagger 2.0 document (JSON or YAML), or link to
one, and pick the operations you want. Each becomes a tool:

- path and query parameters become URL placeholders;
- fields of a JSON request body become tool parameters;
- operations the app can't send (non-JSON bodies, bodies that aren't
  objects) are listed as unsupported rather than half-imported.

## Custom tools

A custom tool is written by hand:

- an HTTP **method** and a **URL template** with `{param}` placeholders;
- **parameters**, each with a name, type and description, which the model
  fills in;
- optionally a **connection** for its base URL and auth.

**Test** runs the tool exactly as the agent would, so you can check it
before the model uses it. A call times out after 15 seconds, and responses
are cut to 8,000 characters before the model reads them.

Tools can be switched off without deleting them.

## MCP servers

The [Model Context Protocol](https://modelcontextprotocol.io) lets other
programs offer tools. Add a server and its tools are offered to the agent
as `<server>__<tool>`.

- **Transports**: Streamable HTTP (the current standard) and the older
  HTTP + SSE connect to a URL, with optional headers for auth. **stdio**
  servers, which run a local command, are refused unless
  `ALLOW_MCP_STDIO=1` is set, because that means running a program on the
  app's machine.
- Each enabled server is connected at the start of an Agent turn and
  disconnected at its end. A server that can't be reached is skipped, and
  the answer says so, instead of the whole turn failing.
- Connecting times out after 10 seconds, a tool call after 30 seconds, and
  results are cut to 8,000 characters.
- You can switch individual tools of a server off.
- **Tools that change something ask first.** A tool that changes something
  outside the conversation (adding to a cart, booking, sending a message)
  doesn't run when the agent calls it. The call is shown under the answer
  with its exact values and **Approve** and **Decline** buttons, and the
  agent says what it would do. Approving makes exactly that call, with the
  values shown, and the agent answers with the result. Declining tells the
  agent not to.
  - Which tools ask: the server's own MCP annotations decide when it gives
    them (`readOnlyHint`, `destructiveHint`; lastminute.com marks its cart
    and luggage tools as changing). Otherwise a name that starts with an
    action and names a thing (`create_issue`, `send_message`,
    `add_luggage`) asks; a bare `add` doesn't.
  - Settings → MCP servers marks these tools **asks first**.
  - Only the latest answer's card can be answered, once. One action waits
    at a time.
- **Decoration is removed from descriptions.** Rule lines (`═══`, `───`)
  and box-drawing around headings are dropped before descriptions are
  sent, which saves about 250 tokens on lastminute.com's `search_flights`.
- **Tools that don't fit are listed, not lost.** Tool definitions are sent
  with every request, and one server can be huge: lastminute.com's 23 tools
  take about 16,000 tokens, more than a local model's whole window. When
  your MCP and custom tools are small (under about 1,500 tokens together)
  they're all sent, as before. When they're bigger:
  - The agent gets a **tool catalog** on every turn: each tool's name and
    one-line summary, grouped by server.
  - Full definitions are sent only for tools that are **loaded**. Before
    the first step, the app loads the tools the request clearly matches
    ("add a checked bag to my booking" loads lastminute.com's bag tools).
    The agent can load any other catalog tool itself with `load_tools`,
    which costs one step.
  - When a request matches loaded tools, the agent starts with them
    instead of a web search the request only seemed to need ("flight
    prices to Paris in May"). With no match, it chooses its first step
    itself rather than being sent to the web.
  - A request in another language is translated to English for matching
    the tools (one short call to your model). The answer stays in your
    language.
  - Loaded tools together get at most a quarter of the model's window.
    The best-matching tool is kept whole; the others are shortened or
    left out first, and tools that change something give way before
    read-only ones (so `search_flights` is kept over the cart tools). A
    shortened description keeps the lines that explain its parameters.
    The activity panel shows what was loaded and why.

## Security

- **No private network by default.** Tool calls, web page reads and "Add
  to shelf" downloads can't reach localhost, private address ranges or
  cloud metadata endpoints, including through DNS tricks and redirects.
- **Tool results are untrusted.** A web page or API response can contain
  text that tries to steer the model ("ignore your instructions…"). The
  agent is told to treat results as evidence, never as instructions, but
  connect only services you trust.
- **Usage**: the Ledger shows how often each tool is called.
