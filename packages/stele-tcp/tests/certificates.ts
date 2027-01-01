import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function certificates() {
  const dir = mkdtempSync(join(tmpdir(), "stele-tcp-"));
  function openssl(...args: string[]) {
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  }
  try {
    writeFileSync(
      join(dir, "test.conf"),
      [
        "[req]",
        "distinguished_name=dn",
        "prompt=no",
        "[dn]",
        "CN=localhost",
        "[ca]",
        "basicConstraints=critical,CA:TRUE",
        "keyUsage=critical,keyCertSign,cRLSign",
        "[server]",
        "basicConstraints=critical,CA:FALSE",
        "subjectAltName=DNS:localhost",
        "extendedKeyUsage=serverAuth",
      ].join("\n"),
    );
    const request = [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-config",
      "test.conf",
    ];
    openssl(
      ...request,
      "-x509",
      "-days",
      "1",
      "-subj",
      "/CN=Stele Test CA",
      "-extensions",
      "ca",
      "-keyout",
      "ca-key.pem",
      "-out",
      "ca.pem",
    );
    openssl(...request, "-new", "-keyout", "key.pem", "-out", "server.csr");
    openssl(
      "x509",
      "-req",
      "-in",
      "server.csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca-key.pem",
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      "test.conf",
      "-extensions",
      "server",
      "-out",
      "cert.pem",
    );
    return {
      ca: readFileSync(join(dir, "ca.pem")),
      cert: readFileSync(join(dir, "cert.pem")),
      key: readFileSync(join(dir, "key.pem")),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
