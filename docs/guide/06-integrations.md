# Integrations

Under **Method → Integrations** you can give Agent mode tools of your own:
HTTP APIs and MCP servers. Each becomes a tool the model can call, next to
the built-in ones (see [Agent mode and deep modes](03-agent-and-deep-modes.md)).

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

## Security

- **No private network by default.** Tool calls, web page reads and "Add
  to shelf" downloads can't reach localhost, private address ranges or
  cloud metadata endpoints, including through DNS tricks and redirects.
- **Tool results are untrusted.** A web page or API response can contain
  text that tries to steer the model ("ignore your instructions…"). The
  agent is told to treat results as evidence, never as instructions, but
  connect only services you trust.
- **Usage**: the Ledger shows how often each tool is called.
