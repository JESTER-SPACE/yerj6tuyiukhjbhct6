import path from 'path';
import { readFileSync, mkdirSync } from 'fs';
import { createClient } from '@supabase/supabase-js';
import { sendToAI } from '../ai/chat';

const db = createClient(process.env.SB_Url!, process.env.SB_Key!)

function wrapText(text: string, maxCharsPerLine: number = 26): string {
  const words = text.trim().replace('.', '').split(/\s+/)
  const resultLines: string[] = [];
  let line = ""

  words.map((word, i) => {
    const formatedWord = word + " "

    if (line.length + formatedWord.length > maxCharsPerLine) {
      resultLines.push(line.trim())
      line = formatedWord
      if (i === words.length - 1) {
        resultLines.push(line.trim())
      }
      return
    }
    if (i === words.length - 1) {
      line += formatedWord
      resultLines.push(line.trim())
      return
    }
    line += formatedWord
  })

  return JSON.stringify({ lines: resultLines });
}



export async function processHookPipeline({ videoPath, platform }: { videoPath: string, platform: "youtube" | "instagram" }) {
  console.log('RUNNING HOOK PIPELINE');

  const hookPromptFilePath = path.resolve("scripts/ai/prompts/onScreenTextPrompt.txt")
  const hookSelectionPromptFilePath = path.resolve("scripts/ai/prompts/hookSelectionPrompt.txt")
  const videoDescriptionPromptFilePath = path.resolve("scripts/ai/prompts/videoDescriptionPrompt.txt")
  const wordHighlightPromptFilePath = path.resolve("scripts/ai/prompts/wordHighlightPrompt.txt")
  const tempDir = path.resolve("scripts", 'temp');

  const hookPromptFile = readFileSync(hookPromptFilePath)
  const hookPrompt = hookPromptFile.toString()
  const videoDescriptionPromptFile = readFileSync(videoDescriptionPromptFilePath)
  const videoDescriptionPrompt = videoDescriptionPromptFile.toString()
  const hookSelectionPromptFile = readFileSync(hookSelectionPromptFilePath)
  const hookSelectionPrompt = hookSelectionPromptFile.toString()
  const wordHighlightPromptFile = readFileSync(wordHighlightPromptFilePath)
  const wordHighlightPrompt = wordHighlightPromptFile.toString()
  const result = { hook: "", description: "" }
  mkdirSync(tempDir, { recursive: true })
  const copyRightDiscliamer = `
This video is shared for commentary, entertainment, and informational purposes. It features content from the original creator and is intended to highlight interesting moments, discussions, and perspectives.
Disclaimer: This is an independent, unofficial channel and is not affiliated with, endorsed by, or operated by the original creator. All original content belongs to its respective owners. Credit belongs to the original creator.
Our goal is to present engaging moments in a concise format for viewers to enjoy and discover the original content.
For original content, please visit the creator's official channels.
If you are the rights holder and have any concerns regarding the use of your content, please contact us.
#debate #politics #shorts
  `

  let retries = 0
  const jobsQueue: Promise<any>[] = []

  const getOnscreenText = async function name() {
    const onScreenTextResponse = await sendToAI({
      prompt: hookPrompt,
      filePath: videoPath
    })

    const onScreenTextSelectResponse = await sendToAI({
      prompt: hookSelectionPrompt.replace('{{TITLES}}', onScreenTextResponse.content),
      filePath: videoPath
    })

    const onScreenTextSearch = onScreenTextSelectResponse.content.match(/^.+?\s[^\w.\s]{2,}$/m)

    if (!onScreenTextSearch) {
      retries++
      if (retries >= 4) {
        throw new Error("OnScreenText Does Not Match");
      }
      await getOnscreenText()
      return
    }

    const highlightedHookResponse = await sendToAI({
      prompt: wordHighlightPrompt.replace('<INSERT_HOOK_TEXT>', onScreenTextSearch[0]),
      filePath: videoPath
    })

    let parsedHook: unknown = null
    try {
      const cleanedJson = highlightedHookResponse.content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
      parsedHook = JSON.parse(cleanedJson)
      if (
        typeof parsedHook !== 'object' ||
        parsedHook === null ||
        !Array.isArray((parsedHook as { lines?: unknown }).lines) ||
        (parsedHook as { lines: unknown[] }).lines.length === 0
      ) {
        parsedHook = null
      } else {
        result.hook = JSON.stringify(parsedHook)
      }
    } catch {
      parsedHook = null
    }

    if (!parsedHook) {
      retries++
      if (retries >= 4) {
        throw new Error("WordHighlight JSON Does Not Match");
      }
      await getOnscreenText()
      return
    }

    retries = 0
  }


  const getDescription = async () => {
    const descriptionResponse = await sendToAI({
      prompt: videoDescriptionPrompt,
      filePath: videoPath
    })

    switch (platform) {
      case 'instagram':
        result.description = descriptionResponse.content
        break;
      case 'youtube':
        result.description = copyRightDiscliamer
        break;
    }
  }

  jobsQueue.push(getOnscreenText())
  jobsQueue.push(getDescription())

  await Promise.all(jobsQueue)

  if (!result.hook || !result.description) {
    throw new Error("Hook PipeLine Failed TO Execute");
  }

  return result
}