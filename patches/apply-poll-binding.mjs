#!/usr/bin/env node
// Build-time patch: bind the poll MCP server to each agent session.
//
// Why: poll-mcp used to trust the room_id/thread_id the model passed, so a
// session working in #general could place a poll in an #infra thread
// (2026-10-20). opencode accepts an `http` mcpServers entry in ACP
// `session/new` / `session/load`, so the daemon can hand every session its own
// poll server whose headers carry that session's room and thread root;
// poll-mcp treats those headers as authoritative.
//
// zooid 0.18.0 runs the tsup bundle in dist/ (Node refuses type stripping under
// node_modules), so this patches the bundled chunk, not the @zooid/acp-client
// sources. The build fails if the anchor is gone instead of silently shipping an
// unbound poll tool.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DIST = "/usr/local/lib/node_modules/zooid/dist";
const MARKER = "[zooid-poll-binding]";

// Old (pre-#54) one-line ternary shape.
const OLD_ANCHOR =
  "    const mcpServers = this.options.contextSpawn ? [await this.options.contextSpawn(contextThreadId ?? threadId, channelId, threadId)] : [];";

// Current shape (zooid #54 added extraMcpSpawn in ensureSession):
//   const mcpServers = [];
//   if (this.options.contextSpawn) {
//     mcpServers.push(await this.options.contextSpawn(..., ..., ...));
//   }
// Match flexibly: optional semicolons, variable renumbering, whitespace.
const NEW_ANCHOR_RE =
  /(^[ \t]*)const (mcpServers\d*) = \[\];\r?\n[ \t]*if \(this\.options\.contextSpawn\) \{\r?\n[ \t]*\2\.push\(await this\.options\.contextSpawn\([^\n]*\)\);?\r?\n[ \t]*\}/m;

function pollInject(indent, mcpVar) {
  const i = indent;
  return `${i}// ${MARKER} Give this session its own poll server, bound to the room and
${i}// thread root it is working in. poll-mcp refuses to place a poll anywhere
${i}// else, so a model that grounded on the wrong room cannot ask a question
${i}// into a foreign thread.
${i}const pollSender = this.options.agent.env?.MATRIX_SENDER;
${i}if (process.env.POLL_MCP_TOKEN && pollSender) {
${i}  ${mcpVar}.push({
${i}    name: "poll",
${i}    type: "http",
${i}    url: process.env.POLL_MCP_URL ?? "http://poll-mcp.coolify.lan/mcp",
${i}    headers: [
${i}      { name: "Authorization", value: "Bearer " + process.env.POLL_MCP_TOKEN },
${i}      { name: "X-Zooid-Sender", value: pollSender },
${i}      { name: "X-Zooid-Room", value: channelId ?? contextThreadId ?? threadId },
${i}      { name: "X-Zooid-Thread", value: contextThreadId ?? threadId },
${i}    ],
${i}  });
${i}} else {
${i}  process.stderr.write(
${i}    "[acp-client] poll binding NOT injected: POLL_MCP_TOKEN or MATRIX_SENDER is missing\\n",
${i}  );
${i}}`;
}

let files;
try {
  files = readdirSync(DIST).filter((f) => f.endsWith(".js"));
} catch (error) {
  console.error(`poll-binding patch: cannot read ${DIST} — ${error.message}`);
  process.exit(1);
}

let patched = 0;
let already = 0;
for (const file of files) {
  const path = join(DIST, file);
  const source = readFileSync(path, "utf8");
  if (source.includes(MARKER)) {
    already += 1;
    continue;
  }
  if (source.includes(OLD_ANCHOR)) {
    const inject = `${OLD_ANCHOR}
    // ${MARKER} Give this session its own poll server, bound to the room and
    // thread root it is working in. poll-mcp refuses to place a poll anywhere
    // else, so a model that grounded on the wrong room cannot ask a question
    // into a foreign thread.
    const pollSender = this.options.agent.env?.MATRIX_SENDER;
    if (process.env.POLL_MCP_TOKEN && pollSender) {
      mcpServers.push({
        name: "poll",
        type: "http",
        url: process.env.POLL_MCP_URL ?? "http://poll-mcp.coolify.lan/mcp",
        headers: [
          { name: "Authorization", value: "Bearer " + process.env.POLL_MCP_TOKEN },
          { name: "X-Zooid-Sender", value: pollSender },
          { name: "X-Zooid-Room", value: channelId ?? contextThreadId ?? threadId },
          { name: "X-Zooid-Thread", value: contextThreadId ?? threadId },
        ],
      });
    } else {
      process.stderr.write(
        "[acp-client] poll binding NOT injected: POLL_MCP_TOKEN or MATRIX_SENDER is missing\\n",
      );
    }`;
    writeFileSync(path, source.replace(OLD_ANCHOR, inject), "utf8");
    patched += 1;
    console.log(`poll-binding patch: applied to dist/${file}`);
    continue;
  }
  const match = source.match(NEW_ANCHOR_RE);
  if (match) {
    const indent = match[1];
    const mcpVar = match[2];
    const inject = `${match[0]}
${pollInject(indent, mcpVar)}`;
    writeFileSync(path, source.replace(NEW_ANCHOR_RE, inject), "utf8");
    patched += 1;
    console.log(`poll-binding patch: applied to dist/${file}`);
    continue;
  }
}

if (patched === 0 && already === 0) {
  console.error(
    "poll-binding patch: ensureSession anchor not found in zooid/dist — zooid changed, refusing to build",
  );
  process.exit(1);
}
if (patched === 0) console.log("poll-binding patch: already applied");
