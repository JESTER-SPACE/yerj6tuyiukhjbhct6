import { createClient } from "@supabase/supabase-js";
import { PostRecord } from "./types";
import { save } from "../../auth/utils/save";
// import trackYt from './youtube'
// import trackIg from './instagram'

const db = createClient(process.env.SB_Url!, process.env.SB_Key!)

async function track() {
    const { data: lastSubmittedPost, error } = await db.from("track_points")
        .select("*")
        .order("updated_at", { ascending: true })
        .limit(1)
        .single<PostRecord>()

    console.log(`${lastSubmittedPost?.username} ${lastSubmittedPost?.platform}`);

    if (error) {
        throw error
    }

    if (!lastSubmittedPost) {
        throw new Error("Track Point Not Found");
    }

    // switch (lastSubmittedPost.platform) {
    //     case "instagram":
    //         await trackIg(lastSubmittedPost)
    //         break;

    //     case "youtube":
    //         await trackYt(lastSubmittedPost)
    //         break;
    // }



}



const envSecretKeys = [
  "SB_Url",
  "SB_Key",
  "Creds",
  "Locations",
  "Proxy_Tkn",
  "Proxy_Api",
] as const;

async function syncEnvToOrgSecrets(options: {
  org: string;
  visibility?: "all" | "private" | "selected";
  selectedRepositoryIds?: number[];
  secretNameMap?: Partial<Record<(typeof envSecretKeys)[number], string>>;
}) {
  for (const envKey of envSecretKeys) {
    const value = process.env[envKey];

    if (!value) {
      throw new Error(`Missing or empty environment variable: ${envKey}`);
    }

    const secretName = options.secretNameMap?.[envKey] ?? envKey;

    await save({
      org: options.org,
      name: secretName,
      value,
      visibility: options.visibility ?? "selected",
      selectedRepositoryIds: options.selectedRepositoryIds,
    });
  }
}

// Example call:
await syncEnvToOrgSecrets({
  org: "your-org-name",
  visibility: "selected",
  selectedRepositoryIds: [123456789, 987654321],
  // Optional: map to UPPER_SNAKE_CASE secret names if desired
  secretNameMap: {
    SB_Url: "SB_URL",
    SB_Key: "SB_KEY",
    Creds: "CREDS",
    Locations: "LOCATIONS",
    Proxy_Tkn: "PROXY_TKN",
    Proxy_Api: "PROXY_API",
  },
});