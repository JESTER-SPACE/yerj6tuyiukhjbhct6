import { processCropPipeline } from "./crop"
import { processPipPipeline } from "./pip"
import { processHookPipeline } from "./hook"
import { processTextPipeline } from "./addText"
import { getVideo } from "../utils/getVideo"
import { downloadVideo } from "../utils/helpers"
import { extractVideoRatio } from "./crop"
import { createClient } from '@supabase/supabase-js';
import { hostFile } from "../utils/hostFile"
import { readFileSync } from 'fs'

let retries = 0
async function selectVideo() {
    try {
        const db = createClient(process.env.SB_Url!, process.env.SB_Key!)
        const video = await getVideo({ table: 'videos' })

        if (!video) {
            throw new Error("Video Was Not Found");
        }

        const inputVideoPath = `video_input_${Date.now()}.mp4`

        await downloadVideo({ url: video.url, outputPath: inputVideoPath })

        const ratio = await extractVideoRatio(inputVideoPath)
        const maxHeight = 600
        const minHeight = 376


        if (ratio.h > maxHeight || ratio.h < minHeight) {
            const { error } = await db.from('videos')
                .delete()
                .eq('code', video.code)

            if (error) {
                console.log(error);
            }

            throw new Error("Invalid Ratio");
        }
        retries = 0
        return { inputVideoPath: inputVideoPath, ratio: ratio }
    } catch (error) {
        retries++
        if (retries >= 4) {
            throw new Error("Could Not Select Video");
        }
        return await selectVideo()
    }
}

interface EventPayload {
    username: string
    time: string
    jobId: string
}

async function processVideoEditPipeline() {
    const jobsQueue: Promise<any>[] = []
    const { inputVideoPath, ratio } = await selectVideo()
    const eventPath = process.env.GITHUB_EVENT_PATH!
    const { inputs }: { inputs: EventPayload } = JSON.parse(readFileSync(eventPath, "utf8"))
    const { username } = inputs
    let pipVideo = ""
    let videoMetadata: { hook?: string, description?: string } = {}
    let platform: "instagram" | "youtube"

    switch (true) {
        case username.includes("instagram"):
            platform = "instagram"
            break;
        case username.includes("youtube"):
            platform = "youtube"
            break;
        default:
            throw new Error("Could Not Determine Account Platform");

    }

    jobsQueue.push(new Promise<void>((resolve) => {
        processHookPipeline({ videoPath: inputVideoPath, platform: platform })
            .then(data => {
                videoMetadata = data
                resolve()
            })
    }))

    jobsQueue.push(new Promise<void>(async (resolve, reject) => {
        try {
            const croppedVideo = await processCropPipeline({ videoPath: inputVideoPath, ratio: ratio })
            pipVideo = await processPipPipeline(croppedVideo)
            resolve()
        } catch (error) {
            reject(error)
        }
    }))

    await Promise.all(jobsQueue)

    if (!Object.keys(videoMetadata)) {
        throw new Error("There Is A Problem With VideoMetaData");
    }

    const { hook, description } = videoMetadata
    const edittedVideo = await processTextPipeline({ videoPath: pipVideo, hook: hook! })
    const videoUrl = await hostFile(edittedVideo)

    console.log(videoUrl);
    console.log('VIDEO EDIT PIPELINE SUCESSFULY EXECUTED');

    return {
        videoUrl: videoUrl,
        description: description,
        hook: hook
    }
}

export { processVideoEditPipeline }