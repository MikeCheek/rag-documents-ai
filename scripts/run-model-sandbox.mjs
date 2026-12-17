// Run the public benchmark in the local app image with its entrypoint bypassed.
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";

const options = [
  "run", "--rm", "-i", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
  "--pids-limit=64", "--memory=256m", "--user", "node",
  "--add-host", "host.docker.internal:host-gateway",
  "-e", "LOCAL_BENCH_URL=http://host.docker.internal:3500/v1",
];
for (const name of ["OPENROUTER_API_KEY", "LOCAL_LLM_API_KEY", "BENCH_FREE_MODEL",
  "BENCH_TARGET", "BENCH_CASES", "BENCH_LOCAL_THINKING", "BENCH_LOCAL_VERIFY_RULES", "BENCH_SET"]) {
  if (Object.hasOwn(process.env, name)) options.push("-e", name);
}
options.push("--entrypoint", "node", "reading-room", "--input-type=module");

const child = spawn("docker", options, { stdio: ["pipe", "inherit", "inherit"] });
child.once("error", error => {
  console.error(`Could not start the Docker benchmark: ${error.message}`);
  process.exitCode = 1;
});
child.once("close", code => { process.exitCode = code ?? 1; });
child.stdin.on("error", error => {
  if (error.code !== "EPIPE") console.error(error.message);
});
createReadStream(new URL("./eval-model-sandbox.mjs", import.meta.url)).pipe(child.stdin);
