import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { lanes } from "./discovery.mjs";

const seconds = (value) => Math.floor(Date.parse(value) / 1000);
const label = (value) =>
  `"${String(value ?? "none")
    .slice(0, 160)
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll('"', '\\"')}"`;
function labels(values) {
  return `{${Object.entries(values)
    .map(([key, value]) => `${key}=${label(value)}`)
    .join(",")}}`;
}

export function canaryMetrics(ledger) {
  const lines = [
    "# TYPE sui_canary_last_discovery_timestamp_seconds gauge",
    "# TYPE sui_canary_pending_handoff_timestamp_seconds gauge",
    "# TYPE sui_canary_last_attempt_timestamp_seconds gauge",
    "# TYPE sui_canary_publication_blocked gauge",
    "# TYPE sui_canary_lane_info gauge",
    "# TYPE sui_canary_prerelease_info gauge",
  ];
  for (const lane of lanes) {
    const state = ledger.lanes[lane] ?? {};
    const discovery = seconds(state.lastDiscovery);
    if (Number.isFinite(discovery)) {
      lines.push(
        `sui_canary_last_discovery_timestamp_seconds${labels({ lane })} ${discovery}`
      );
    }
    const attempted = seconds(state.lastAttempt?.startedAt);
    if (Number.isFinite(attempted)) {
      lines.push(
        `sui_canary_last_attempt_timestamp_seconds${labels({ lane })} ${attempted}`
      );
    }
    const prerelease = state.lastPrereleaseAttempt;
    if (prerelease) {
      lines.push(
        `sui_canary_prerelease_info${labels({
          lane,
          attempted: prerelease.tag,
          stage: prerelease.stage,
          outcome: prerelease.status,
          validated: state.lastPrereleaseValidated?.tag,
        })} 1`
      );
    }
    const publication = state.publication;
    const handedOff = state.handoff;
    const terminal =
      publication?.hostedTerminal &&
      publication.tagObject === handedOff?.tagObject;
    const signed = seconds(handedOff?.signedAt);
    if (lane !== "devnet" && !terminal && Number.isFinite(signed)) {
      lines.push(
        `sui_canary_pending_handoff_timestamp_seconds${labels({ lane })} ${signed}`
      );
    }
    const blocked = publication?.status === "blocked";
    lines.push(
      `sui_canary_publication_blocked${labels({ lane })} ${blocked ? 1 : 0}`
    );
    lines.push(
      `sui_canary_lane_info${labels({
        lane,
        observed: state.head?.tag,
        discovery: state.discovery?.status,
        attempted: state.lastAttempt?.tag,
        stage: state.lastAttempt?.stage,
        outcome: state.lastAttempt?.status,
        validated: state.lastValidated?.tag,
        published: state.lastPromoted?.version,
        publication: lane === "devnet" ? "canary-only" : publication?.status,
      })} 1`
    );
  }
  return `${lines.join("\n")}\n`;
}

// Prometheus node_exporter's textfile collector reads only the renamed .prom.
export async function writeCanaryMetrics(directory, ledger) {
  const temp = path.join(directory, `.canary-${randomUUID()}`);
  try {
    await fs.writeFile(temp, canaryMetrics(ledger), {
      flag: "wx",
      mode: 0o600,
    });
    await fs.rename(temp, path.join(directory, "sui-canary.prom"));
  } finally {
    await fs.rm(temp, { force: true });
  }
}
