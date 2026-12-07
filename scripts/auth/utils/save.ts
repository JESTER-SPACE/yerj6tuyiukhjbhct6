import { Octokit } from "@octokit/rest";
import sodium from "libsodium-wrappers";

const ENV_SECRET_KEYS = [
  "SB_Url",
  "SB_Key",
  "Creds",
  "Locations",
  "Proxy_Tkn",
  "Proxy_Api",
] as const;

type EnvSecretKey = (typeof ENV_SECRET_KEYS)[number];

interface SyncAllReposOptions {
  org: string;
  secretNameMap?: Partial<Record<EnvSecretKey, string>>;
}

export async function save({
  org,
  secretNameMap,
}: SyncAllReposOptions): Promise<void> {
  const token = process.env.G_Key;
  if (!token) {
    throw new Error("Missing G_Key environment variable");
  }
  if (!org) {
    throw new Error("Missing organization name");
  }

  const octokit = new Octokit({ auth: token });

  const { data: publicKey } = await octokit.request(
    "GET /orgs/{org}/actions/secrets/public-key",
    { org }
  );

  await sodium.ready;
  const binKey = sodium.from_base64(
    publicKey.key,
    sodium.base64_variants.ORIGINAL
  );

  for (const envKey of ENV_SECRET_KEYS) {
    const rawValue = process.env[envKey];
    if (!rawValue) {
      throw new Error(`Missing or empty environment variable: ${envKey}`);
    }

    const binSec = sodium.from_string(rawValue);
    const encBytes = sodium.crypto_box_seal(binSec, binKey);
    const encryptedValue = sodium.to_base64(
      encBytes,
      sodium.base64_variants.ORIGINAL
    );

    const secretName = secretNameMap?.[envKey] ?? envKey;

    await octokit.request("PUT /orgs/{org}/actions/secrets/{secret_name}", {
      org,
      secret_name: secretName,
      encrypted_value: encryptedValue,
      key_id: publicKey.key_id,
      visibility: "all",
    });

    console.log(`Saved org secret for all repos: ${secretName}`);
  }
}