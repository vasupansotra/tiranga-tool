import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { VisionExtractResult } from '../src/types.ts';

let client: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment.');
  }
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return client;
}

function getHttpStatus(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const s = (err as { status?: unknown }).status;
    if (typeof s === 'number') return s;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callModelExtract(
  model: string,
  thinkingLevel: ThinkingLevel,
  mimeType: string,
  cleanBase64: string
): Promise<VisionExtractResult> {
  const ai = getAiClient();

  const response = await ai.models.generateContent({
    model,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: cleanBase64,
          },
        },
        {
          text:
            'Carefully read ONLY the real WinGo 30s / Big-Small game screen (such as tiranagam.ai). ' +
            'CRITICAL: If a "WinGo 30s Analytics" dashboard window is also visible anywhere in the frame, completely IGNORE the dashboard and read ONLY from the game UI itself. ' +
            'Accuracy on every digit is critical—inspect characters one-by-one without guessing: ' +
            '1) roundId: the CURRENT active Period/Issue number shown right next to/above the countdown timer (17 digits like 2026121310005XXXX; return null if not clearly visible), ' +
            '2) countdownSeconds: exact remaining seconds (0-30) on the active timer, ' +
            '3) winningNumber & winningSide: the TOPMOST row in the "Game history" table (BIG if 5-9, SMALL if 0-4), ' +
            '4) bigStake / smallStake / bigParticipants / smallParticipants: ONLY if total pool money or user counts are explicitly shown on the game UI; otherwise null and stakesVisibleOnScreen=false, ' +
            '5) recentNumbers: visible rows from the "Game history" table (NOT "My history" or "Chart") in strict TOP-TO-BOTTOM (newest-first) order, up to 10 rows. For each row read exact Period digits (roundId), the Number column digit (0-9 — carefully distinguish 3 vs 8, 5 vs 6, 0 vs 8, 1 vs 7), and verify it matches the printed "Big" (5-9) or "Small" (0-4) text in the Big/Small column.',
        },
      ],
    },
    config: {
      thinkingConfig: { thinkingLevel },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          roundId: { type: Type.STRING, nullable: true },
          countdownSeconds: { type: Type.INTEGER, nullable: true },
          winningNumber: { type: Type.INTEGER, nullable: true },
          winningSide: {
            type: Type.STRING,
            enum: ['BIG', 'SMALL'],
            nullable: true,
          },
          bigStake: { type: Type.NUMBER, nullable: true },
          smallStake: { type: Type.NUMBER, nullable: true },
          bigParticipants: { type: Type.INTEGER, nullable: true },
          smallParticipants: { type: Type.INTEGER, nullable: true },
          stakesVisibleOnScreen: { type: Type.BOOLEAN },
          recentNumbers: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                roundId: { type: Type.STRING, nullable: true },
                number: { type: Type.INTEGER },
                side: { type: Type.STRING, enum: ['BIG', 'SMALL'] },
              },
              required: ['number', 'side'],
            },
          },
          rawSummary: { type: Type.STRING },
        },
        required: ['stakesVisibleOnScreen', 'recentNumbers', 'rawSummary'],
      },
    },
  });

  const text = (response.text ?? '{}').trim();
  return JSON.parse(text) as VisionExtractResult;
}

export async function extractWinGoFromFrame(
  base64Data: string,
  mimeType: string = 'image/jpeg'
): Promise<VisionExtractResult> {
  const cleanBase64 = base64Data.includes(',')
    ? base64Data.split(',')[1]
    : base64Data;

  const attempts: Array<{ model: string; thinking: ThinkingLevel; delayMs: number }> = [
    { model: 'gemini-3.5-flash-lite', thinking: ThinkingLevel.LOW, delayMs: 0 },
    { model: 'gemini-3.5-flash-lite', thinking: ThinkingLevel.MINIMAL, delayMs: 500 },
    { model: 'gemini-4-hydrogen', thinking: ThinkingLevel.LOW, delayMs: 0 },
  ];

  let lastError: unknown;
  for (const attempt of attempts) {
    if (attempt.delayMs > 0) {
      await sleep(attempt.delayMs);
    }
    try {
      return await callModelExtract(
        attempt.model,
        attempt.thinking,
        mimeType,
        cleanBase64
      );
    } catch (err) {
      lastError = err;
      const status = getHttpStatus(err);
      // Retry / fallback only on rate-limit (429) or transient overload (503)
      if (status !== 429 && status !== 503) {
        throw err;
      }
    }
  }

  throw lastError;
}
