export function redirectHollowDependency(manifest, name, stubPath) {
  const escapedName = name.replace(/-/g, "[\\-]");
  const entry = new RegExp(
    `^(\\s*)${escapedName}[ \\t]*=[ \\t]*(\\{[\\s\\S]*?\\}|[^\\r\\n]*)`,
    "gm"
  );
  return manifest.replace(entry, (_, indent, value) => {
    // Cargo's `dep:<name>` feature requires the dependency to stay optional.
    const optional = /(?:^\{|,)\s*optional\s*=\s*true\s*[,}]/.test(value);
    return `${indent}${name} = { path = ${JSON.stringify(stubPath)}, default-features = false${optional ? ", optional = true" : ""} }`;
  });
}
