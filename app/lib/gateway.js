const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");

const MODE = process.env.GATEWAY_MODE === "nftables" ? "nftables" : "off";
const ARP_PATH = process.env.ARP_TABLE_PATH || (MODE === "off" ? null : "/proc/net/arp");

let appliedSignature = null;
let queue = Promise.resolve();

function applyAllowList(ips) {
  const lines = ["flush set inet homenet allowed"];
  if (ips.length) lines.push(`add element inet homenet allowed { ${ips.join(", ")} }`);

  return new Promise((resolve, reject) => {
    const nft = spawn("nft", ["-f", "-"], { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    nft.stderr.on("data", (chunk) => (stderr += chunk));
    nft.on("error", reject);
    nft.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(stderr.trim() || `nft exited ${code}`))
    );
    nft.stdin.end(lines.join("\n") + "\n");
  });
}

// One transaction replaces the whole allow-list, so the firewall can only ever
// match what the database says is online.
function sync(ips) {
  if (MODE === "off") return queue;
  const clean = [...new Set(ips.filter((ip) => net.isIPv4(ip)))].sort();
  const signature = clean.join(",");
  if (signature === appliedSignature) return queue;

  queue = queue.then(async () => {
    try {
      await applyAllowList(clean);
      appliedSignature = signature;
    } catch (err) {
      appliedSignature = null;
      console.error("Gateway update failed:", err.message);
    }
  });
  return queue;
}

function macFor(ip) {
  if (!ARP_PATH) return null;
  try {
    const row = fs
      .readFileSync(ARP_PATH, "utf8")
      .split("\n")
      .slice(1)
      .map((line) => line.trim().split(/\s+/))
      .find((cols) => cols[0] === ip);
    const mac = row && row[3] ? row[3].toLowerCase() : null;
    return mac && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) && mac !== "00:00:00:00:00:00"
      ? mac
      : null;
  } catch {
    return null;
  }
}

module.exports = { MODE, sync, macFor };
