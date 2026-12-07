import { Octokit } from "@octokit/rest";
import sodium from "libsodium-wrappers";

type OrgSecretVisibility = "all" | "private" | "selected";

interface SaveOrgSecretInput {
  name: string;
  value: string;
  org?: string;
  visibility?: OrgSecretVisibility;
  selectedRepositoryIds?: number[];
}

async function save({
  name,
  value,
  org = process.env.GH_ORG ?? process.env.GITHUB_REPOSITORY!.split("/")[0],
  visibility = "selected",
  selectedRepositoryIds,
}: SaveOrgSecretInput) {
  if (!process.env.G_Key) {
    throw new Error("Missing G_Key environment variable");
  }

  if (!org) {
    throw new Error("Missing organization name (set GH_ORG or GITHUB_REPOSITORY)");
  }

  if (visibility === "selected" && (!selectedRepositoryIds || selectedRepositoryIds.length === 0)) {
    throw new Error("selectedRepositoryIds is required when visibility is 'selected'");
  }

  const octokit = new Octokit({ auth: process.env.G_Key });

  // 1. Fetch the organization's Actions public key
  const { data: publicKey } = await octokit.request(
    "GET /orgs/{org}/actions/secrets/public-key",
    {
      org,
    }
  );

  // 2. Seal the secret value with libsodium
  await sodium.ready;
  const binKey = sodium.from_base64(
    publicKey.key,
    sodium.base64_variants.ORIGINAL
  );
  const binSec = sodium.from_string(value);
  const encBytes = sodium.crypto_box_seal(binSec, binKey);
  const encryptedValue = sodium.to_base64(
    encBytes,
    sodium.base64_variants.ORIGINAL
  );

  // 3. Create or update the organization secret
  await octokit.request(
    "PUT /orgs/{org}/actions/secrets/{secret_name}",
    {
      org,
      secret_name: name,
      encrypted_value: encryptedValue,
      key_id: publicKey.key_id,
      visibility,
      ...(visibility === "selected"
        ? { selected_repository_ids: selectedRepositoryIds }
        : {}),
    }
  );
}

export { save };