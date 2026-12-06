import { spawnSync } from "node:child_process";

// Policy checks and candidate exports must see the same real objects.
export function runTrustedGit(
  repo,
  args,
  { encoding, gpg, keyring, maxBuffer = 32 * 1024 * 1024 } = {}
) {
  const result = spawnSync(
    "git",
    [
      "-C",
      repo,
      ...(gpg
        ? ["-c", "gpg.format=openpgp", "-c", `gpg.openpgp.program=${gpg}`]
        : []),
      ...args,
    ],
    {
      encoding,
      maxBuffer,
      timeout: 30_000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...(keyring ? { GNUPGHOME: keyring } : {}),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    }
  );
  if (result.error) throw result.error;
  return result;
}
