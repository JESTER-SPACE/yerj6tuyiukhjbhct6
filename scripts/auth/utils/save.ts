import { Octokit } from "@octokit/rest";
import sodium from "libsodium-wrappers";


interface SyncAllReposOptions {
  org?: string;
  secretNameMap?: Record<string, string>,
}

export async function save({
  org,
  secretNameMap,
}: SyncAllReposOptions): Promise<void> {
  const token = process.env.G_Key!;

  if (!org) {
    org = "JESTER-SPACE"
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

  for (const secretName in secretNameMap) {
    const rawValue = secretNameMap[secretName]
    const binSec = sodium.from_string(rawValue);
    const encBytes = sodium.crypto_box_seal(binSec, binKey);
    const encryptedValue = sodium.to_base64(
      encBytes,
      sodium.base64_variants.ORIGINAL
    );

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