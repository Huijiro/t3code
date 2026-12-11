// Development entry: `node src/main.ts [--pair <url>] [--server <origin> --token <token>]`.
// `t3 tui` is the real entry; it issues the session itself.
import { runTui } from "./index.ts";

const arg = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

const server = arg("--server");
const token = arg("--token");
const pairingUrl = arg("--pair");

void runTui({
  ...(server && token ? { local: { httpBaseUrl: server, token } } : {}),
  ...(pairingUrl ? { pairingUrl } : {}),
  cwd: process.cwd(),
}).then((code) => process.exit(code));
