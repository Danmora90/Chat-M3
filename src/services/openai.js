import OpenAI from "openai";

/**
 * Crea y configura el cliente oficial de OpenAI
 * @returns {OpenAI} Cliente configurado
 */
export function createOpenAIClient() {
    return new OpenAI({
        apiKey: process.env.OPENAI_API_KEY,
    });
}

export const createOpenAIModel = createOpenAIClient;
