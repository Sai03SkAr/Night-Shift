// Appends lines to a shared log through the locked fallback, as a shift that runs alone does. usage: node append-child.ts <log file> <name> <count>
import { shiftLogger } from "../../src/lib/log-channel.ts";

const [file = "", name = "child", count = "0"] = process.argv.slice(2);
const log = shiftLogger({ file, quiet: true });
for (let index = 0; index < Number(count); index++) log.append("STEP", `${name} ${index}`);
