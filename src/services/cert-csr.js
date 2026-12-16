// Private key and certificate signing request (PKCS#10), built here.
//
// Node can generate keys and sign, but has no CSR builder, so the request is
// encoded by hand (DER). Only the CSR goes to a certificate provider; the
// private key is written straight to a Secret on the target cluster and never
// leaves it in any response, log or record.

import crypto from "node:crypto";

const len = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));
const int = (n) => tlv(0x02, Buffer.from([n]));
const utf8 = (s) => tlv(0x0c, Buffer.from(String(s), "utf8"));
const printable = (s) => tlv(0x13, Buffer.from(String(s), "ascii"));
const bitString = (buf) => tlv(0x03, Buffer.concat([Buffer.from([0]), buf]));
const octet = (buf) => tlv(0x04, buf);
function oid(str) {
  const p = str.split(".").map(Number);
  const out = [40 * p[0] + p[1]];
  for (const v of p.slice(2)) {
    const bytes = [];
    let x = v;
    do { bytes.unshift(x & 0x7f); x = Math.floor(x / 128); } while (x > 0);
    for (let i = 0; i < bytes.length - 1; i++) bytes[i] |= 0x80;
    out.push(...bytes);
  }
  return tlv(0x06, Buffer.from(out));
}

const OID = { CN: "2.5.4.3", O: "2.5.4.10", OU: "2.5.4.11", C: "2.5.4.6", L: "2.5.4.7", ST: "2.5.4.8", extReq: "1.2.840.113549.1.9.14", san: "2.5.29.17", sha256Rsa: "1.2.840.113549.1.1.11" };

function rdn(subject) {
  const parts = [];
  for (const k of ["C", "ST", "L", "O", "OU", "CN"]) {
    if (!subject[k]) continue;
    parts.push(set(seq(oid(OID[k]), k === "C" ? printable(subject[k]) : utf8(subject[k]))));
  }
  return seq(...parts);
}

function sanExtension(dnsNames) {
  const names = Buffer.concat(dnsNames.map((d) => tlv(0x82, Buffer.from(d, "ascii")))); // [2] dNSName
  return seq(oid(OID.san), octet(seq(names)));
}

const HOST_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i;

/**
 * New RSA key and CSR. subject = { CN, O?, OU?, C?, ST?, L? }; dnsNames go in subjectAltName.
 * Returns { keyPem, csrPem }.
 */
export function createKeyAndCsr({ subject = {}, dnsNames = [], bits = 2048 } = {}) {
  if (!subject.CN) throw new Error("A common name is required");
  const sans = [...new Set([subject.CN, ...dnsNames].map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
  for (const d of sans) if (!HOST_RE.test(d)) throw new Error(`Not a valid host name: ${d}`);
  if (![2048, 3072, 4096].includes(bits)) throw new Error("Key size must be 2048, 3072 or 4096");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: bits });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const attributes = tlv(0xa0, seq(oid(OID.extReq), set(seq(sanExtension(sans)))));
  const info = seq(int(0), rdn(subject), spki, attributes);
  const signature = crypto.sign("sha256", info, privateKey);
  const csr = seq(info, seq(oid(OID.sha256Rsa), tlv(0x05, Buffer.alloc(0))), bitString(signature));
  const csrPem = `-----BEGIN CERTIFICATE REQUEST-----\n${csr.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE REQUEST-----\n`;
  return { keyPem: privateKey.export({ type: "pkcs8", format: "pem" }), csrPem, dnsNames: sans };
}

/** Does this certificate belong to this private key? */
export function certMatchesKey(certPem, keyPem) {
  try {
    const cert = new crypto.X509Certificate(firstPem(certPem));
    return cert.checkPrivateKey(crypto.createPrivateKey(keyPem));
  } catch { return false; }
}

export function firstPem(pem) {
  const m = String(pem || "").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  return m ? m[0] : "";
}
