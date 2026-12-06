import { execFileSync } from "node:child_process";

const regularMember =
  /^-[rwxStTs-]{9}\s+\d+\/\d+\s+\d+\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2} (.+)$/;

// Keep whitespace in the member name; callers validate the full path.
export function listRegularArchiveMembers(archive, maxBuffer = 256 * 1024) {
  const listing = execFileSync(
    "tar",
    [
      "--force-local",
      "--numeric-owner",
      "--quoting-style=escape",
      "-tvzf",
      archive,
    ],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, LC_ALL: "C", TZ: "UTC" },
      maxBuffer,
      timeout: 60_000,
    }
  );
  const lines = listing.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => regularMember.exec(line)?.[1]);
}
