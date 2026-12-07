import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI, MediaResolution } from '@google/genai';
import { AI_RESPONSE_SCHEMA } from '@/app/lib/pre-grade-ai';
import { handleProcess, type ModelCall, type ModelReply } from '@/app/lib/pre-grade-ai-handler';

// POST { images: [{ side: 'front'|'back', data: base64 JPEG }], centering } -> { result, model } | { error }
// Behind the dashboard auth middleware (signed-in owner only). Photos are sent to Gemini for this one
// request and are not stored or logged anywhere.
export const runtime = 'nodejs';
export const maxDuration = 60;

// Same key and model as the pre-grade-bench project (Firebase secret GEMINI_API_KEY, param GEMINI_MODEL).
const MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.6-flash';

async function callGemini({ model, prompt, images, signal }: ModelCall): Promise<ModelReply> {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const reply = await ai.models.generateContent({
        model,
        contents: [{
            role: 'user',
            parts: [
                ...images.map(img => ({ inlineData: { mimeType: 'image/jpeg', data: img.data } })),
                { text: prompt },
            ],
        }],
        config: {
            responseMimeType: 'application/json',
            responseJsonSchema: AI_RESPONSE_SCHEMA,
            mediaResolution: MediaResolution.MEDIA_RESOLUTION_HIGH,
            maxOutputTokens: 8192,
            abortSignal: signal,
        },
    });
    return {
        text: reply.text,
        finishReason: reply.candidates?.[0]?.finishReason,
        blockReason: reply.promptFeedback?.blockReason,
    };
}

export async function POST(request: NextRequest) {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ error: { code: 'bad_request', message: 'The request body was not JSON.' } }, { status: 400 });
    }
    const res = await handleProcess(body, { apiKey: process.env.GEMINI_API_KEY, model: MODEL, callModel: callGemini });
    return NextResponse.json(res.body, { status: res.status });
}
